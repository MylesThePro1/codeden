import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClaudeSdkStatus,
  FsListResponse,
  InboxCounts,
  ReorderProjectsResponse,
  SecretsStatus,
  SessionDetail,
  SetupStatus,
  StartSessionResponse,
  TranscriptSearchResponse,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src";
import type { Exec } from "../src/services/exec";
import { removeTree } from "./support/remove-tree";

const TOKEN = "a".repeat(64);
let home: string;
let server: RunningServer;

const fakeExec: Exec = async (command, args) => {
  const key = [command, ...args].join(" ");
  const ok = (stdout: string) => ({
    code: 0,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: command,
  });
  if (key === "codex --version") return ok("codex-cli 0.160.1");
  if (key === "codex login status") return ok("Logged in using ChatGPT");
  return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
};

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-routes-"));
  mkdirSync(join(home, "user", "work", "app"), { recursive: true });
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    exec: fakeExec,
    userHome: join(home, "user"),
  });
});

afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
    json: () => JSON.parse(text) as unknown,
  };
};

describe("api routes", () => {
  it("serves the read-only diagnostics report", async () => {
    const res = await call("GET", "/diagnostics");
    expect(res.status).toBe(200);
    const body = res.json() as {
      sessionsByProvider: unknown[];
      toolLatency: Record<string, unknown>;
    };
    expect(Array.isArray(body.sessionsByProvider)).toBe(true);
    expect(body.toolLatency).toMatchObject({
      sampledCalls: 0,
      totalCalls: 0,
      coverage: 0,
      p50Ms: null,
      p90Ms: null,
      p95Ms: null,
    });
  });

  it("validates bodies and maps service errors", async () => {
    const bad = await call("POST", "/sessions", { projectId: 5 });
    expect(bad.status).toBe(400);
    expect(bad.json()).toMatchObject({ error: { code: "bad_request" } });
    const missing = await call("POST", "/sessions", { projectId: "nope", input: { text: "x" } });
    expect(missing.status).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: "project_not_found" } });
    expect((await call("GET", "/sessions/nope")).status).toBe(404);
  });

  it("keeps a start queued with a visible reason when no runner is available", async () => {
    const folder = join(home, "user", "work", "app");
    const project = (
      await call("POST", "/projects", { source: { type: "local", path: folder } })
    ).json() as {
      project: { id: string };
    };
    const start = StartSessionResponse.parse(
      (
        await call("POST", "/sessions", { projectId: project.project.id, input: { text: "hi" } })
      ).json(),
    );
    if (start.status !== "started") throw new Error("expected started");
    await server.services.sessions.launching.get(start.sessionId);
    const detail = SessionDetail.parse((await call("GET", `/sessions/${start.sessionId}`)).json());
    expect(detail.session.status).toBe("queued");
    expect(detail.session.provider).toBe("claude");
    expect(detail.session.workspace?.waiting?.reason).toContain(
      "Waiting for the runner to connect",
    );
    // A queued start isn't a failed run: no inbox item to dismiss until the runner gives up.
    expect(InboxCounts.parse((await call("GET", "/inbox/counts")).json())).toMatchObject({
      open: 0,
    });
  });

  it("pins and reorders projects, and rejects an incomplete order", async () => {
    const add = async (name: string) => {
      const folder = join(home, "user", "work", name);
      mkdirSync(folder, { recursive: true });
      const res = await call("POST", "/projects", { source: { type: "local", path: folder } });
      return (res.json() as { project: { id: string } }).project.id;
    };
    const a = await add("one");
    const b = await add("two");
    const c = await add("three");
    expect((await call("PATCH", `/projects/${c}`, { pinned: true })).json()).toMatchObject({
      pinned: true,
    });
    const listed = async () =>
      ((await call("GET", "/projects")).json() as Array<{ id: string }>).map((p) => p.id);
    expect(await listed()).toEqual([c, a, b]);

    const reordered = await call("PUT", "/projects/order", { projectIds: [c, b, a] });
    expect(reordered.status).toBe(200);
    expect(ReorderProjectsResponse.parse(reordered.json()).projects.map((p) => p.id)).toEqual([
      c,
      b,
      a,
    ]);
    expect(await listed()).toEqual([c, b, a]);

    const incomplete = await call("PUT", "/projects/order", { projectIds: [c, b] });
    expect(incomplete.status).toBe(400);
    expect(incomplete.json()).toMatchObject({
      error: { code: "invalid_order", message: expect.stringContaining(`missing: ${a}`) },
    });
    expect((await call("PUT", "/projects/order", { projectIds: "x" })).status).toBe(400);
    expect(await listed()).toEqual([c, b, a]);
  });

  it("reports Claude Code support as ready from the workspace SDK", async () => {
    const status = ClaudeSdkStatus.parse((await call("GET", "/setup/claude-sdk")).json());
    expect(status).toMatchObject({ state: "ready", source: "workspace", location: null });
    const install = ClaudeSdkStatus.parse((await call("POST", "/setup/claude-sdk/install")).json());
    expect(install.state).toBe("ready");
  });

  it("serves first-run setup status, login commands and completion", async () => {
    const status = SetupStatus.parse((await call("GET", "/setup/status")).json());
    expect(status.ready).toBe(true);
    expect(status.checks.find((c) => c.id === "codex")).toMatchObject({
      state: "ok",
      loggedIn: true,
    });
    expect(status.checks.find((c) => c.id === "claude")?.fix?.kind).toBe("install");
    expect((await call("POST", "/setup/login/codex")).json()).toMatchObject({
      command: "codex login",
    });
    expect((await call("POST", "/setup/login/opencode")).json()).toMatchObject({
      tool: "opencode",
      command: "opencode auth login",
    });
    expect((await call("POST", "/setup/login/rm")).status).toBe(400);
    const seen: string[] = [];
    const off = server.services.store.subscribe((events) =>
      seen.push(...events.map((e) => e.type)),
    );
    await call("POST", "/setup/complete");
    off();
    expect(seen).toContain("settings.updated");
    expect(SetupStatus.parse((await call("GET", "/setup/status")).json()).setupCompleted).toBe(
      true,
    );
    const settings = (await call("GET", "/settings")).json() as { setup: { completed: boolean } };
    expect(settings.setup.completed).toBe(true);
  });

  it("saves provider settings without waiting for role sessions to be retired", async () => {
    const roles = server.services.orchestration.roles;
    const original = roles.applyProviderSettings.bind(roles);
    const calls: unknown[] = [];
    // Stopping a session can take the runner many seconds: these retirements never end.
    roles.applyProviderSettings = (previous) => {
      calls.push(previous);
      return new Promise<void>(() => {});
    };
    try {
      const res = await call("PATCH", "/settings", {
        providers: { orchestrator: { provider: "codex" } },
      });
      expect(res.status).toBe(200);
      expect(res.json()).toMatchObject({ providers: { orchestrator: { provider: "codex" } } });
      // Handed the settings as they were, to tell which role's provider changed.
      expect(calls).toMatchObject([{ orchestrator: { provider: "auto" } }]);
    } finally {
      roles.applyProviderSettings = original;
    }
  });

  it("saves ordered model lists with full provider/model ids, or refuses a bare unknown", async () => {
    const providers = [
      {
        id: "opencode",
        displayName: "OpenCode",
        capabilities: {},
        models: [
          {
            id: "opencode-go/subq-savant-1.4-free",
            label: "SubQ Savant",
            efforts: [],
            free: true,
          },
          { id: "opencode-go/muse-ember-1.1", label: "Muse Ember 1.1", efforts: [] },
        ],
      },
    ];
    const spy = vi.spyOn(server.services.runner, "providers").mockReturnValue(providers as never);
    try {
      const bare = await call("PATCH", "/settings", {
        providers: { agent: { models: [{ provider: "opencode", model: "subq-savant-1.4-free" }] } },
      });
      expect(bare.status).toBe(200);
      expect(
        (bare.json() as { providers: { agent: { models: unknown[] } } }).providers.agent.models,
      ).toEqual([
        { provider: "opencode", model: "opencode-go/subq-savant-1.4-free", effort: null },
      ]);
      // A project's own list goes through the same check.
      const project = await call("PATCH", "/settings", {
        providers: {
          projectModels: {
            p1: { pm: [{ provider: "opencode", model: "subq-savant-1.4-free" }] },
          },
        },
      });
      expect(project.status).toBe(200);
      expect(
        (project.json() as { providers: { projectModels: Record<string, unknown> } }).providers
          .projectModels.p1,
      ).toMatchObject({ pm: [{ model: "opencode-go/subq-savant-1.4-free" }] });
      const unknown = await call("PATCH", "/settings", {
        providers: { agent: { models: [{ provider: "opencode", model: "no-such-model" }] } },
      });
      expect(unknown.status).toBe(400);
      expect(unknown.json()).toMatchObject({ error: { code: "unknown_model" } });
      // A model the catalog lists but doesn't report free (or a known-dead one) is refused.
      const paid = await call("PATCH", "/settings", {
        providers: { agent: { models: [{ provider: "opencode", model: "muse-ember-1.1" }] } },
      });
      expect(paid.status).toBe(400);
      expect(paid.json()).toMatchObject({ error: { code: "model_not_free" } });
      // A malformed custom-models value is the settings schema's 400, not a 500 here.
      const malformed = await call("PATCH", "/settings", { models: { custom: { opencode: {} } } });
      expect(malformed.status).toBe(400);
      expect(malformed.json()).toMatchObject({ error: { code: "invalid_settings" } });
    } finally {
      spy.mockRestore();
    }
  });

  it("saves a project list against the project's own model catalog", async () => {
    const folder = join(home, "user", "work", "projcat");
    mkdirSync(folder, { recursive: true });
    const project = (
      (await call("POST", "/projects", { source: { type: "local", path: folder } })).json() as {
        project: { id: string };
      }
    ).project;
    const providers = [
      {
        id: "opencode",
        displayName: "OpenCode",
        capabilities: { projectModels: true },
        models: [{ id: "opencode-go/muse-ember-1.1-free", label: "Muse Ember 1.1", efforts: [] }],
      },
    ];
    const spies = [
      vi.spyOn(server.services.runner, "providers").mockReturnValue(providers as never),
      vi.spyOn(server.services.runner, "isConnected").mockReturnValue(true),
      vi.spyOn(server.services.runner, "request").mockResolvedValue({
        models: [
          { id: "opencode-go/Worker", label: "Worker", efforts: [], free: true, dataPolicy: {} },
        ],
        warnings: [],
      } as never),
    ];
    try {
      const res = await call("PATCH", "/settings", {
        providers: {
          projectModels: {
            [project.id]: { pm: [{ provider: "opencode", model: "Worker" }] },
          },
        },
      });
      expect(res.status).toBe(200);
      expect(
        (res.json() as { providers: { projectModels: Record<string, { pm: unknown[] }> } })
          .providers.projectModels[project.id]?.pm,
      ).toEqual([{ provider: "opencode", model: "opencode-go/Worker", effort: null }]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("lists folders for the picker starting at home", async () => {
    const listing = FsListResponse.parse((await call("GET", "/fs/list")).json());
    expect(listing.path).toBe(join(home, "user"));
    expect(listing.entries.map((e) => e.name)).toEqual(["work"]);
    const inner = FsListResponse.parse(
      (await call("GET", `/fs/list?path=${encodeURIComponent(join(home, "user", "work"))}`)).json(),
    );
    expect(inner.entries.map((e) => e.name)).toEqual(["app"]);
  });

  it("reads and writes provider config files through the guard", async () => {
    const put = await call("PUT", "/files", { root: "claude", path: "CLAUDE.md", content: "# Me" });
    expect(put.json()).toMatchObject({ exists: true, content: "# Me" });
    const read = await call("GET", "/files?root=claude&path=CLAUDE.md");
    expect(read.json()).toMatchObject({ content: "# Me" });
    expect((await call("GET", "/files?root=claude&path=../escape.txt")).status).toBe(403);
    expect((await call("GET", "/files?root=claude&path=.credentials.json")).status).toBe(403);
  });

  it("serves artifacts with safe headers", async () => {
    const artifact = server.services.artifacts.save({
      bytes: Buffer.from("<svg onload=alert(1)>"),
      name: 'evil".svg',
      mediaType: "image/svg+xml",
      kind: "file",
    });
    const res = await call("GET", `/artifacts/${artifact.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.text).toBe("<svg onload=alert(1)>");
    expect((await call("GET", "/artifacts/missing")).status).toBe(404);
  });

  it("stores secrets without ever returning them", async () => {
    expect((await call("PUT", "/secrets/elevenlabs.apiKey", { value: "sk-secret" })).status).toBe(
      200,
    );
    const status = await call("GET", "/secrets");
    expect(status.text).not.toContain("sk-secret");
    const parsed = SecretsStatus.parse(status.json());
    expect(parsed.backend).toBe("memory");
    expect(parsed.keys.find((k) => k.key === "elevenlabs.apiKey")?.set).toBe(true);
    expect((await call("PUT", "/secrets/aws.secretKey", { value: "x" })).status).toBe(400);
    await call("DELETE", "/secrets/elevenlabs.apiKey");
    expect(
      SecretsStatus.parse((await call("GET", "/secrets")).json()).keys.every((k) => !k.set),
    ).toBe(true);
  });

  it("searches transcripts behind the install token and validates the query", async () => {
    const path = `/search/transcripts?q=${encodeURIComponent('"prisma migrate" OR NEAR(')}`;
    expect((await fetch(`${server.url}/api${path}`)).status).toBe(401);
    const res = await call("GET", path);
    expect(res.status).toBe(200);
    expect(TranscriptSearchResponse.parse(res.json())).toEqual({
      query: '"prisma migrate" OR NEAR(',
      hits: [],
      nextCursor: null,
    });
    const filtered = await call(
      "GET",
      "/search/transcripts?q=cart%00hook&role=pm&includeArchived=false&cursor=12&limit=5",
    );
    expect(filtered.status).toBe(200);
    expect(TranscriptSearchResponse.parse(filtered.json())).toMatchObject({ query: "cart hook" });
    expect((await call("GET", "/search/transcripts?q=")).status).toBe(400);
    expect((await call("GET", "/search/transcripts?q=cart&limit=500")).status).toBe(400);
    expect((await call("GET", "/search/transcripts?q=cart&cursor=next")).status).toBe(400);
    expect((await call("GET", "/search/transcripts?q=cart&role=boss")).status).toBe(400);
    expect((await call("GET", "/search/transcripts?q=cart&kinds=bogus")).status).toBe(400);
    expect((await call("GET", "/search/transcripts?q=cart&toolKinds=bogus")).status).toBe(400);
    expect(
      (
        await call(
          "GET",
          "/search/transcripts?q=cart&kinds=tool_call&toolKinds=command&from=2026-01-01T00:00:00.000Z&to=2026-02-01T00:00:00.000Z",
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          "GET",
          "/search/transcripts?q=cart&from=2026-02-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z",
        )
      ).status,
    ).toBe(400);
  });
});
