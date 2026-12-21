import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunnerEvent } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { prepareWorkspace } from "../src/workspace/worktree";
import { makeRepo, removeDir, sh, tempDir, write } from "./helpers";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0).reverse()) removeDir(dir);
});

function setup() {
  const repo = makeRepo();
  const home = tempDir("codeden-home-");
  dirs.push(repo, home);
  const events: RunnerEvent[] = [];
  const ctx = {
    home,
    supervisor: new ProcessSupervisor(),
    emit: (e: RunnerEvent) => events.push(e),
  };
  return { repo, home, ctx };
}

const prepare = (sessionId: string, repoPath: string, extra: Record<string, unknown> = {}) => ({
  name: "workspace.prepare" as const,
  sessionId,
  repoPath,
  strategy: "worktree" as const,
  setupCommands: [],
  ...extra,
});

/** A path as git prints it (forward slashes), compared without case. */
const key = (path: string) => resolve(path).replaceAll("\\", "/").toLowerCase();

/** Every checkout `git worktree list` reports for `branch`: one at most, never two. */
function checkoutsOf(repo: string, branch: string): string[] {
  const paths: string[] = [];
  let path = "";
  for (const line of sh(repo, "worktree", "list", "--porcelain").split(/\r?\n/)) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}`) paths.push(key(path));
  }
  return paths;
}

describe("workspace.prepare when a branch already has a worktree", () => {
  it("attaches to that worktree instead of failing on the branch being checked out", async () => {
    const { repo, ctx } = setup();
    const first = await prepareWorkspace(prepare("session-a", repo, { branch: "shared" }), ctx);
    write(first.cwd, "work.txt", "committed\n");
    sh(first.cwd, "add", "-A");
    sh(first.cwd, "commit", "-q", "-m", "work");
    const head = sh(first.cwd, "rev-parse", "HEAD");

    const second = await prepareWorkspace(prepare("session-b", repo, { branch: "shared" }), ctx);
    expect(second).toMatchObject({ cwd: first.cwd, branch: "shared", created: false });
    expect(sh(second.cwd, "rev-parse", "HEAD")).toBe(head);
    expect(checkoutsOf(repo, "shared")).toEqual([key(first.cwd)]);
  });

  it("refuses a dirty worktree another session holds, naming it and what to do", async () => {
    const { repo, ctx } = setup();
    const first = await prepareWorkspace(prepare("session-a", repo, { branch: "shared" }), ctx);
    write(first.cwd, "notes.txt", "uncommitted\n");

    const second = prepareWorkspace(prepare("session-b", repo, { branch: "shared" }), ctx);
    await expect(second).rejects.toMatchObject({
      code: "worktree_in_use",
      message: expect.stringContaining(first.cwd),
    });
    await expect(second).rejects.toThrow(/shared/);
    await expect(second).rejects.toThrow(/uncommitted changes/);
    await expect(second).rejects.toThrow(
      /Inspect it, wait for its session to finish, or release it/,
    );
    expect(readFileSync(join(first.cwd, "notes.txt"), "utf8")).toBe("uncommitted\n");
    expect(checkoutsOf(repo, "shared")).toEqual([key(first.cwd)]);
  });

  it("prunes a stale worktree record and then creates the worktree", async () => {
    const { repo, ctx } = setup();
    const first = await prepareWorkspace(prepare("session-a", repo, { branch: "shared" }), ctx);
    removeDir(first.cwd);
    expect(sh(repo, "worktree", "list", "--porcelain")).toContain("shared");

    const second = await prepareWorkspace(prepare("session-b", repo, { branch: "shared" }), ctx);
    expect(second).toMatchObject({ branch: "shared", created: true });
    expect(key(second.cwd)).not.toBe(key(first.cwd));
    expect(existsSync(second.cwd)).toBe(true);
    expect(checkoutsOf(repo, "shared")).toEqual([key(second.cwd)]);
  });

  it("drops only the stale record it looked up, never another missing worktree (#436)", async () => {
    const { repo, ctx } = setup();
    const held = await prepareWorkspace(prepare("session-held", repo, { branch: "held" }), ctx);
    // A staged change that exists only in the held worktree's index.
    write(held.cwd, "staged.txt", "staged only\n");
    sh(held.cwd, "add", "staged.txt");
    const admin = sh(held.cwd, "rev-parse", "--absolute-git-dir");
    const stale = await prepareWorkspace(prepare("session-stale", repo, { branch: "shared" }), ctx);
    removeDir(held.cwd);
    removeDir(stale.cwd);

    const second = await prepareWorkspace(prepare("session-b", repo, { branch: "shared" }), ctx);
    expect(second.created).toBe(true);
    // The unrelated missing registration and its index are untouched.
    expect(sh(repo, "worktree", "list", "--porcelain")).toContain(held.cwd.replaceAll("\\", "/"));
    expect(existsSync(join(admin, "index"))).toBe(true);
  });

  it("never makes a second worktree for one branch", async () => {
    const { repo, ctx } = setup();
    const first = await prepareWorkspace(prepare("session-a", repo, { branch: "shared" }), ctx);
    const second = await prepareWorkspace(prepare("session-b", repo, { branch: "shared" }), ctx);
    const third = await prepareWorkspace(prepare("session-c", repo, { branch: "shared" }), ctx);
    expect([second.cwd, third.cwd]).toEqual([first.cwd, first.cwd]);
    expect(checkoutsOf(repo, "shared")).toHaveLength(1);
  });

  it("never attaches a session to the project folder itself", async () => {
    const { repo, ctx } = setup();
    await expect(
      prepareWorkspace(prepare("session-a", repo, { branch: "main" }), ctx),
    ).rejects.toMatchObject({
      code: "worktree_in_use",
      message: expect.stringContaining("project folder itself"),
    });
  });

  it("reattaches a detached worktree to its branch and keeps uncommitted work", async () => {
    const { repo, ctx } = setup();
    const first = await prepareWorkspace(prepare("session-a", repo, { branch: "shared" }), ctx);
    write(first.cwd, "wip.txt", "not committed\n");
    sh(first.cwd, "checkout", "-q", "--detach");

    const again = await prepareWorkspace(prepare("session-a", repo, { branch: "shared" }), ctx);
    expect(again).toMatchObject({ cwd: first.cwd, branch: "shared", created: false });
    expect(sh(again.cwd, "symbolic-ref", "--short", "HEAD")).toBe("shared");
    expect(readFileSync(join(again.cwd, "wip.txt"), "utf8")).toBe("not committed\n");
  });
});
