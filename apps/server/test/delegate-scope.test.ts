import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, waitUntil } from "./support/harness";

let h: Awaited<ReturnType<typeof startHarness>>;
let projectBId: string;
let repoB: string;

beforeAll(async () => {
  h = await startHarness();
  repoB = join(h.home, "repoB");
  mkdirSync(repoB, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repoB, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(repoB, "README.md"), "# test\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const created = await h.api("POST", "/projects", { source: { type: "local", path: repoB } });
  projectBId = (created.body as { project: { id: string } }).project.id;
}, 60_000);

afterAll(async () => {
  await h?.close();
});

async function startSession(projectId: string): Promise<string> {
  const res = await h.api("POST", "/sessions", {
    projectId,
    provider: "fake",
    purpose: "parent",
    input: { text: "parent work" },
  });
  const id = (res.body as { sessionId: string }).sessionId;
  await waitUntil(async () => ((await h.detail(id)).session.status === "idle" ? true : undefined));
  return id;
}

describe("delegate children scope", () => {
  it("lists children in the caller's project and refuses another project's session", async () => {
    const parentA = await startSession(h.projectId);
    const delRes = await h.server.services.tools.call(
      "delegate_task",
      {
        goal: "child work",
      },
      {
        role: "agent",
        sessionId: parentA,
        projectId: h.projectId,
        caller: "mcp",
        signal: new AbortController().signal,
      },
    );
    expect(delRes.isError, delRes.text).toBe(false);

    const parentB = await startSession(projectBId);

    const res = await h.server.services.tools.call(
      "list_delegate_children",
      {
        sessionId: parentB,
      },
      {
        role: "agent",
        sessionId: parentA,
        projectId: h.projectId,
        caller: "mcp",
        signal: new AbortController().signal,
      },
    );
    expect(res.isError).toBe(true);
    expect(res.text).toContain("list_delegate_children can only read sessions in this project");

    const res2 = await h.server.services.tools.call(
      "list_delegate_children",
      {
        sessionId: parentA,
      },
      {
        role: "agent",
        sessionId: parentA,
        projectId: h.projectId,
        caller: "mcp",
        signal: new AbortController().signal,
      },
    );
    expect(res2.isError).toBe(false);
  });
});
