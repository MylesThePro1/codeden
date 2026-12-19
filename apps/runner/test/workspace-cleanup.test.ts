import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ProjectCleanup } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { classifyIgnored } from "../src/workspace/ignored";
import { removeWithLeftovers } from "../src/workspace/leftover-processes";
import { checkExpected, inspectWorkspace } from "../src/workspace/recovery";
import { removeWorkspace } from "../src/workspace/removal";
import { emptyTrash } from "../src/workspace/trash";
import { prepareWorkspace } from "../src/workspace/worktree";
import { makeRepo, removeDir, sh, tempDir, write } from "./helpers";

/**
 * Worktree removal classification: project-declared cleanup (#226/#771), expanded build/cache
 * defaults, and releasing a moved or detached branch whose work is already pushed.
 */

const homes: string[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => emptyTrash(home)));
  for (const dir of dirs.splice(0).reverse()) removeDir(dir);
});

function setup(projectJson?: unknown, gitignore = "node_modules/\n") {
  const files: Record<string, string> = { "README.md": "# demo\n", ".gitignore": gitignore };
  if (projectJson !== undefined)
    files[".codeden/project.json"] = JSON.stringify(projectJson, null, 2);
  const repo = makeRepo(files);
  const home = tempDir("codeden-home-");
  dirs.push(repo, home);
  homes.push(home);
  const ctx = { home, supervisor: new ProcessSupervisor(), emit: () => undefined };
  return { repo, home, ctx };
}

const prepare = (sessionId: string, repoPath: string, extra: Record<string, unknown> = {}) => ({
  name: "workspace.prepare" as const,
  sessionId,
  repoPath,
  strategy: "worktree" as const,
  projectSlug: "demo",
  setupCommands: [],
  ...extra,
});

const remove = (repoPath: string, path: string, extra: Record<string, unknown> = {}) => ({
  name: "workspace.remove" as const,
  repoPath,
  path,
  ...extra,
});

const inspect = (
  repoPath: string,
  path: string,
  branch: string | null,
  extra: Record<string, unknown> = {},
) => ({
  name: "workspace.inspect" as const,
  sessionId: "sess",
  repoPath,
  path,
  branch,
  users: [],
  ...extra,
});

const cleanup = (over: Partial<ProjectCleanup> = {}): ProjectCleanup => ({
  teardown: [],
  disposable: [],
  ...over,
});

/** A removal as the runner command runs it, with nothing real to stop in the folder. */
async function removeWith(command: ReturnType<typeof remove>, home: string, logs: string[]) {
  return removeWithLeftovers(command, {
    home,
    supervisor: new ProcessSupervisor(),
    terminals: { closeUnder: async () => undefined } as never,
    docker: null,
    processes: { table: async () => [], kill: async () => undefined },
    log: (message) => logs.push(message),
  });
}

describe("ignored files before removal", () => {
  it("treats known build output as disposable, and blocks on an unknown ignored folder", async () => {
    const { repo, home, ctx } = setup(undefined, "node_modules/\n.venv/\ncache/\n");
    const wt = await prepareWorkspace(prepare("sess-ignored", repo), ctx);
    write(wt.cwd, "node_modules/pkg/index.js", "x");
    write(wt.cwd, ".venv/lib/python/site.py", "x");
    write(wt.cwd, "cache/notes.txt", "the only copy");

    const classified = await classifyIgnored(wt.cwd, []);
    expect(classified.known).toContain("node_modules/");
    expect(classified.known).toContain(".venv/");
    expect(classified.unknown).toEqual(["cache/"]);

    const result = await inspectWorkspace(inspect(repo, wt.cwd, wt.branch), home, [], cleanup());
    expect(result.blocker).toContain("cache/");
    expect(result.blocker).not.toContain("node_modules");
    expect(result.blockerCode).toBe("ignored_files");
  });

  it("deletes only ignored entries a disposable glob matches, never a tracked file", async () => {
    const { repo, home, ctx } = setup(
      { cleanup: { disposable: ["cache/**", "tracked.txt"] } },
      "cache/\nkeep/\n",
    );
    // Tracked even though cache/ is ignored: a disposable glob must never claim it.
    write(repo, "cache/tracked.txt", "committed\n");
    sh(repo, "add", "-f", "cache/tracked.txt");
    sh(repo, "commit", "-q", "-m", "tracked cache file");

    const wt = await prepareWorkspace(prepare("sess-disposable", repo), ctx);
    write(wt.cwd, "cache/generated.bin", "x");
    write(wt.cwd, "keep/mine.txt", "y");

    const classified = await classifyIgnored(wt.cwd, ["cache/**", "tracked.txt"]);
    expect(classified.disposable).toContain("cache/generated.bin");
    expect(classified.disposable).not.toContain("cache/tracked.txt");
    expect(classified.unknown).toContain("keep/");

    // cache/ is excused; keep/ still blocks and is named.
    const declared = { teardown: [], disposable: ["cache/**", "tracked.txt"] };
    const result = await inspectWorkspace(inspect(repo, wt.cwd, wt.branch), home, [], declared);
    expect(result.blocker).toContain("keep/");
    expect(result.blocker).not.toContain("cache/");

    // Once the undeclared folder is gone, only known output and disposable matches remain:
    // the removal goes through, deleting the worktree (never following the tracked file).
    rmSync(join(wt.cwd, "keep"), { recursive: true, force: true });
    const cleared = await inspectWorkspace(
      inspect(repo, wt.cwd, wt.branch, { reserve: "clean" }),
      home,
      [],
      declared,
    );
    expect(cleared.blocker).toBeNull();
    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: cleared.recovery }),
        home,
        undefined,
        [],
        declared,
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);
  });

  it("refuses a disposable glob that points outside the worktree", async () => {
    const { repo, ctx } = setup({ cleanup: { disposable: ["../outside/**"] } });
    const wt = await prepareWorkspace(prepare("sess-outside", repo), ctx);
    for (const pattern of ["../outside/**", "/etc/**", "C:/Windows/**"]) {
      await expect(classifyIgnored(wt.cwd, [pattern])).rejects.toMatchObject({
        code: "workspace_protected",
      });
    }
  });

  it("runs the project's teardown in the worktree, then removes it", async () => {
    const marker = tempDir("codeden-marker-");
    dirs.push(marker);
    const markerFile = join(marker, "ran.txt").replace(/\\/g, "/");
    const command = `node -e "require('fs').writeFileSync(process.argv[1], 'ran')" "${markerFile}"`;
    const { repo, home, ctx } = setup({ cleanup: { teardown: [command] } }, "cache/\n");
    const wt = await prepareWorkspace(prepare("sess-teardown", repo), ctx);
    // An ignored folder nobody declared disposable: teardown is the project's declaration.
    write(wt.cwd, "cache/left.bin", "x");

    const logs: string[] = [];
    const result = await removeWith(remove(repo, wt.cwd), home, logs);
    expect(result.removed).toBe(true);
    expect(result.teardown?.[0]).toMatchObject({ command, ok: true, exitCode: 0 });
    expect(readFileSync(markerFile, "utf8")).toBe("ran");
    expect(existsSync(wt.cwd)).toBe(false);
  });

  it("keeps a failed teardown audited, without blocking the removal", async () => {
    const { repo, home, ctx } = setup({ cleanup: { teardown: ['node -e "process.exit(3)"'] } });
    const wt = await prepareWorkspace(prepare("sess-teardown-fails", repo), ctx);

    const logs: string[] = [];
    const result = await removeWith(remove(repo, wt.cwd), home, logs);
    expect(result.removed).toBe(true);
    expect(result.teardown?.[0]?.ok).toBe(false);
    expect(logs.some((line) => line.includes("cleanup:") && line.includes("failed"))).toBe(true);
  });
});

describe("a moved or detached branch", () => {
  it("is released with a reason once its head is pushed", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-drift", repo), ctx);
    const branch = wt.branch as string;
    write(wt.cwd, "work.txt", "done\n");
    sh(wt.cwd, "add", "-A");
    sh(wt.cwd, "commit", "-q", "-m", "work");
    const head = sh(wt.cwd, "rev-parse", "HEAD");
    sh(wt.cwd, "checkout", "-q", "--detach");

    // No remote holds the commit: it would be lost.
    const refused = await inspectWorkspace(inspect(repo, wt.cwd, branch), home, [], cleanup());
    expect(refused.blocker).toContain("not on origin");
    expect(refused.blockerCode).toBe("branch_changed");

    // Once origin has it, the detached checkout is released, with the reason recorded.
    sh(wt.cwd, "update-ref", `refs/remotes/origin/${branch}`, head);
    const released = await inspectWorkspace(
      inspect(repo, wt.cwd, branch, { reserve: "clean" }),
      home,
      [],
      cleanup(),
    );
    expect(released.blocker).toBeNull();
    expect(released.releaseReason).toContain("is pushed");
    expect(released.recovery?.checkedOut).toBeNull();
    await expect(checkExpected(wt.cwd, released.recovery as never)).resolves.toBeUndefined();
    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: released.recovery }),
        home,
        undefined,
        [],
        cleanup(),
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);
  });

  it("keeps the stop for unpushed commits and for tracked changes, naming them", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-unpushed", repo), ctx);
    const branch = wt.branch as string;
    write(wt.cwd, "work.txt", "done\n");
    sh(wt.cwd, "add", "-A");
    sh(wt.cwd, "commit", "-q", "-m", "work");
    sh(wt.cwd, "checkout", "-q", "--detach");

    const unpushed = await inspectWorkspace(inspect(repo, wt.cwd, branch), home, [], cleanup());
    expect(unpushed.blocker).toContain("1 local commit is not on origin");
    expect(unpushed.blockerCode).toBe("branch_changed");

    write(wt.cwd, "README.md", "edited\n");
    const dirty = await inspectWorkspace(inspect(repo, wt.cwd, branch), home, [], cleanup());
    expect(dirty.blocker).toContain("tracked files have uncommitted changes (README.md)");
    expect(dirty.blockerCode).toBe("branch_changed");
  });
});
