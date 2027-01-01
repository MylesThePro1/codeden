import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateProjectResponse, StartSessionResponse } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isProcessAlive, type RunningServer, readLiveRunnerLock, startServer } from "../src";
import { RUNNER_REQUEST_TIMEOUT_FLOOR_MS, waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";

const TOKEN = "e".repeat(64);

describe("session path claims after restart", () => {
  let home: string;
  let repo: string;
  let first: RunningServer | undefined;
  let second: RunningServer | undefined;

  const boot = (): Promise<RunningServer> =>
    startServer({
      port: 0,
      dataDir: join(home, "data"),
      token: TOKEN,
      enableFakeProvider: true,
      waitForRunner: true,
      secrets: "memory",
      checkSetupOnStart: false,
      userHome: home,
      realtimeFlushMs: 10,
      runnerRequestTimeoutFloorMs: RUNNER_REQUEST_TIMEOUT_FLOOR_MS,
      turnLimit: { machine: async () => ({ freeBytes: 64 * 1024 ** 3, cores: 64 }) },
      machinePressure: {
        probe: async () => ({
          cpuPercent: 10,
          availableBytes: 64 * 1024 ** 3,
          totalBytes: 128 * 1024 ** 3,
        }),
      },
    });

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "codeden-claim-restart-"));
    repo = join(home, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(repo, "README.md"), "# test\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
  });

  afterAll(async () => {
    const locks = [first, second]
      .map((server) => (server ? readLiveRunnerLock(server.paths.runnerLock) : undefined))
      .filter((lock): lock is NonNullable<typeof lock> => !!lock);
    await second?.close({ stopRunner: true });
    await first?.close({ stopRunner: true });
    const deadline = Date.now() + 10_000;
    while (locks.some((lock) => isProcessAlive(lock.pid)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await removeTree(home);
  });

  it("restores only live session claims and never replays stale claim history", async () => {
    const liveServer = await boot();
    first = liveServer;
    const headers = {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    };
    const api = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${liveServer.url}/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as unknown };
    };
    const created = CreateProjectResponse.parse(
      (await api("POST", "/projects", { source: { type: "local", path: repo } })).body,
    );
    const projectId = created.project.id;
    liveServer.services.settings.update({ limits: { maxActiveSessions: 100 } });
    await waitUntil(() => liveServer.runner?.mcpProxyUrl ?? undefined);

    const live = StartSessionResponse.parse(
      (
        await api("POST", "/sessions", {
          projectId,
          provider: "fake",
          workKey: "issue:401",
          purpose: "Live holder",
          scope: { paths: ["src/live.ts"] },
          input: { text: "hold [approval]" },
        })
      ).body,
    );
    if (live.status !== "started") throw new Error(`expected started: ${live.status}`);
    await waitUntil(async () => {
      const res = await api("GET", `/sessions/${live.sessionId}`);
      return (res.body as { session: { status: string } }).session.status === "waiting"
        ? true
        : undefined;
    });

    const ended = StartSessionResponse.parse(
      (
        await api("POST", "/sessions", {
          projectId,
          provider: "fake",
          workKey: "issue:402",
          purpose: "Stopped holder",
          scope: { paths: ["src/ended.ts"] },
          input: { text: "hold [approval]" },
        })
      ).body,
    );
    if (ended.status !== "started") throw new Error(`expected started: ${ended.status}`);
    await waitUntil(async () => {
      const res = await api("GET", `/sessions/${ended.sessionId}`);
      return (res.body as { session: { status: string } }).session.status === "waiting"
        ? true
        : undefined;
    });
    await api("POST", `/sessions/${ended.sessionId}/stop`);

    liveServer.store.append([
      {
        type: "factory.path_claim.updated",
        sessionId: null,
        payload: {
          action: "claimed",
          claim: {
            projectId,
            sessionId: "stale-session",
            path: "src/stale.ts",
            source: "explicit",
            claimedAt: new Date().toISOString(),
          },
          reason: "work_started",
        },
      },
    ]);

    const lock = readLiveRunnerLock(liveServer.paths.runnerLock);
    await liveServer.close({ stopRunner: true });
    const deadline = Date.now() + 10_000;
    while (lock && isProcessAlive(lock.pid) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    first = undefined;

    second = await boot();
    await waitUntil(() => second?.runner?.mcpProxyUrl ?? undefined);
    const restored = second.services.factory.data.pathClaims.list(projectId);
    expect(restored).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: live.sessionId,
          path: "src/live.ts",
          source: "explicit",
        }),
      ]),
    );
    expect(restored.some((claim) => claim.sessionId === ended.sessionId)).toBe(false);
    expect(restored.some((claim) => claim.sessionId === "stale-session")).toBe(false);
  });
});
