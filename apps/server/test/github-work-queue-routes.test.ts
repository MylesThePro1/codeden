import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import type { Exec } from "../src/services/exec";
import { FakeGithub } from "./support/fake-github";
import { removeTree } from "./support/remove-tree";

const TOKEN = "a".repeat(64);

function fakeExec(): Exec {
  return async (command, args) => {
    const ok = (stdout: string) => ({
      code: 0,
      stdout,
      stderr: "",
      notFound: false,
      timedOut: false,
      path: command,
    });
    if (command === "gh" && args[0] === "auth" && args[1] === "token") return ok("tok-1\n");
    if (command === "git") {
      const sub = args.slice(2).join(" ");
      if (sub === "rev-parse --show-toplevel") return ok(args[1] ?? "");
      if (sub === "remote get-url origin") return ok("https://github.com/acme/widgets.git\n");
      if (sub === "symbolic-ref --short HEAD") return ok("main\n");
      if (sub === "symbolic-ref --short refs/remotes/origin/HEAD") return ok("origin/main\n");
      if (sub === "rev-parse --verify --quiet refs/remotes/origin/HEAD") return ok("sha\n");
      if (sub.startsWith("ls-remote --symref origin HEAD"))
        return ok("ref: refs/heads/main\tHEAD\n");
    }
    return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
  };
}

describe("work queue routes", () => {
  let server: RunningServer | undefined;
  let home: string;

  afterEach(async () => {
    await server?.close();
    if (home) await removeTree(home);
    server = undefined;
  });

  it("sends to the PM once while pending, and takes an old issue into the factory", async () => {
    home = mkdtempSync(join(tmpdir(), "codeden-wq-routes-"));
    const folder = join(home, "work", "widgets");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "VISION.md"), "# Widgets\n\nA widget shop.\n");
    const gh = new FakeGithub();
    gh.addIssue({ title: "A real issue" });
    server = await startServer({
      port: 0,
      dataDir: join(home, "data"),
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      exec: fakeExec(),
      userHome: join(home, "user"),
      github: { fetch: gh.fetch, baseUrl: "https://api.github.test", sync: false },
    });
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${server?.url}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, json: () => JSON.parse(text) as unknown };
    };
    const created = (
      await call("POST", "/projects", { source: { type: "local", path: folder } })
    ).json() as { project: { id: string } };
    const projectId = created.project.id;
    await server.services.github.syncNow(projectId);

    const sent = await call("POST", "/github/work-queue/send-to-pm", {
      projectId,
      kind: "issue",
      number: 1,
    });
    expect(sent.status).toBe(200);
    expect(sent.json()).toMatchObject({ status: "sent" });
    const again = await call("POST", "/github/work-queue/send-to-pm", {
      projectId,
      kind: "issue",
      number: 1,
    });
    expect(again.json()).toMatchObject({ status: "already_pending" });

    const mode = await call("PUT", `/projects/${projectId}/autonomy`, {
      mode: "software_factory",
      limits: { dailyBudget: { usd: 1 } },
    });
    expect(mode.status).toBe(200);

    const started = await call("POST", "/github/work-queue/start-factory-item", {
      projectId,
      kind: "issue",
      number: 1,
    });
    expect(started.status).toBe(200);
    expect(server.services.factory.data.items(projectId).some((i) => i.issue?.number === 1)).toBe(
      true,
    );

    const missing = await call("POST", "/github/work-queue/start-factory-item", {
      projectId,
      kind: "issue",
      number: 99,
    });
    expect(missing.status).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: "work_queue_entry_not_found" } });
  }, 120_000);
});
