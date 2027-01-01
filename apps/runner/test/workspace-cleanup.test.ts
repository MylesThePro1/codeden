import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, toNamespacedPath } from "node:path";
import type { ProjectCleanup } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { classifyIgnored, disposable as disposableEntry } from "../src/workspace/ignored";
import { freeWorkspace, removeWithLeftovers } from "../src/workspace/leftover-processes";
import { checkExpected, inspectWorkspace, recoverCheckout } from "../src/workspace/recovery";
import { removeWorkspace } from "../src/workspace/removal";
import { emptyTrash, trashDir } from "../src/workspace/trash";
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

const listed = (repo: string) => sh(repo, "worktree", "list", "--porcelain");

/** What an interrupted in-place delete leaves: no `.git`, some files gone, the rest kept. */
function halfDelete(cwd: string): void {
  write(cwd, "node_modules/pkg/index.js", "left over\n");
  rmSync(join(cwd, ".git"));
  rmSync(join(cwd, ".gitignore"));
}

/** A removal as the runner command runs it, with nothing real to stop in the folder. */
async function removeWith(command: ReturnType<typeof remove>, home: string, logs: string[]) {
  return removeWithLeftovers(command, {
    home,
    supervisor: new ProcessSupervisor(),
    terminals: { closeUnder: async () => undefined } as never,
    docker: null,
    log: (message) => logs.push(message),
  });
}

describe("ignored files before removal", () => {
  it("treats worktree-only build, staging and test output as disposable", async () => {
    const ignored = [
      "dist-worker/",
      ".wrangler/",
      ".codeden-dev/",
      ".stage/",
      "release/",
      "playwright-report/",
      "test-results/",
      ".open-next/",
      "*.log",
    ];
    const { repo, home, ctx } = setup(undefined, `${ignored.join("\n")}\n`);
    // A tracked parent, so Git lists apps/desktop/.stage itself rather than all of apps/.
    write(repo, "apps/desktop/tracked.txt", "tracked\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "desktop folder");
    const wt = await prepareWorkspace(prepare("sess-output", repo), ctx);
    for (const path of [
      "dist-worker/main.js",
      ".wrangler/state/kv.bin",
      ".codeden-dev/codeden.db",
      "apps/desktop/.stage/app.exe",
      "release/CodeDen.exe",
      "playwright-report/index.html",
      "test-results/run.json",
      ".open-next/worker.js",
      "debug.log",
    ])
      write(wt.cwd, path, "x");

    const classified = await classifyIgnored(wt.cwd, []);
    expect(classified.unknown).toEqual([]);
    const inspected = await inspectWorkspace(
      inspect(repo, wt.cwd, wt.branch, { reserve: "clean" }),
      home,
      [],
      cleanup(),
    );
    expect(inspected.blocker).toBeNull();
    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: inspected.recovery }),
        home,
        undefined,
        [],
        cleanup(),
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);
  });

  it("matches a whole ignored directory with a contents glob (#438)", async () => {
    const disposable = ["cache/**", "logs/**"];
    const { repo, home, ctx } = setup({ cleanup: { disposable } }, "cache/\nlogs/\n");
    const wt = await prepareWorkspace(prepare("sess-dir-glob", repo), ctx);
    write(wt.cwd, "cache/generated.bin", "x");
    write(wt.cwd, "logs/debug.txt", "x");

    const classified = await classifyIgnored(wt.cwd, disposable);
    expect(classified.disposable).toEqual(expect.arrayContaining(["cache/", "logs/"]));
    expect(classified.unknown).toEqual([]);
    // Anchored patterns stay anchored: a folder of the same name deeper down is not excused.
    expect(disposableEntry("src/cache/", disposable)).toBe(false);

    const inspected = await inspectWorkspace(
      inspect(repo, wt.cwd, wt.branch, { reserve: "clean" }),
      home,
      [],
      cleanup({ disposable }),
    );
    expect(inspected.blocker).toBeNull();
    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: inspected.recovery }),
        home,
        undefined,
        [],
        cleanup({ disposable }),
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);
  });

  it("treats known build output as disposable, and blocks on an unknown ignored folder", async () => {
    const { repo, home, ctx } = setup(
      undefined,
      "node_modules/\n.venv/\ncache/\n.wrangler/\n*.log\n",
    );
    const wt = await prepareWorkspace(prepare("sess-ignored", repo), ctx);
    write(wt.cwd, "node_modules/pkg/index.js", "x");
    write(wt.cwd, ".venv/lib/python/site.py", "x");
    write(wt.cwd, ".wrangler/state/kv.bin", "x");
    write(wt.cwd, "debug.log", "x");
    write(wt.cwd, "cache/notes.txt", "the only copy");

    const classified = await classifyIgnored(wt.cwd, []);
    expect(classified.known).toContain("node_modules/");
    expect(classified.known).toContain(".venv/");
    expect(classified.known).toContain(".wrangler/");
    expect(classified.known).toContain("debug.log");
    expect(classified.unknown).toEqual(["cache/"]);

    const result = await inspectWorkspace(inspect(repo, wt.cwd, wt.branch), home, [], cleanup());
    expect(result.blocker).toContain("cache/");
    expect(result.blocker).not.toContain("node_modules");
    expect(result.blockerCode).toBe("ignored_files");
  });

  it("releases an ignored lockfile only beside a tracked one of another package manager", async () => {
    const { repo, home, ctx } = setup(undefined, "bun.lock\n");
    write(repo, "package-lock.json", "{}\n");
    write(repo, "tool/package.json", "{}\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-q", "-m", "npm project");
    const wt = await prepareWorkspace(prepare("sess-lock", repo), ctx);
    write(wt.cwd, "bun.lock", "{}");
    expect((await classifyIgnored(wt.cwd, [])).known).toEqual(["bun.lock"]);
    const free = await inspectWorkspace(inspect(repo, wt.cwd, wt.branch), home);
    expect(free.blocker).toBeNull();

    // No tracked lockfile in this folder: it may be the only record of the versions in use.
    write(wt.cwd, "tool/bun.lock", "{}");
    expect((await classifyIgnored(wt.cwd, [])).unknown).toEqual(["tool/bun.lock"]);
  });

  it.runIf(process.platform === "win32")(
    "saves and removes a worktree holding files with Windows reserved names, losing no other",
    async () => {
      const { repo, home, ctx } = setup();
      const wt = await prepareWorkspace(prepare("sess-nul", repo), ctx);
      write(wt.cwd, "draft.txt", "keep me\n");
      write(wt.cwd, "null.txt", "keep me too\n");
      for (const name of ["nul", "README-dir/aux"]) {
        mkdirSync(dirname(join(wt.cwd, name)), { recursive: true });
        writeFileSync(toNamespacedPath(join(wt.cwd, name)), "stray output\n");
      }

      const saved = await inspectWorkspace(
        inspect(repo, wt.cwd, wt.branch, { reserve: "save" }),
        home,
      );
      expect(saved.blocker).toBeNull();
      expect(saved.releaseReason).toContain("nul");
      expect(saved.releaseReason).toContain("README-dir/aux");
      const tree = saved.recovery?.tree ?? "";
      expect(sh(repo, "ls-tree", "-r", "--name-only", tree).trim().split(/\r?\n/)).toEqual([
        ".gitignore",
        "README.md",
        "draft.txt",
        "null.txt",
      ]);

      const removed = await removeWith(
        remove(repo, wt.cwd, { expected: saved.recovery }),
        home,
        [],
      );
      expect(removed.removed).toBe(true);
      await emptyTrash(home);
      expect(existsSync(wt.cwd)).toBe(false);
      expect(readdirSync(trashDir(home))).toEqual([]);
    },
  );

  it("only treats a whole ignored build folder as disposable, never a file inside a tracked one", async () => {
    const { repo, home, ctx } = setup(undefined, "build/\ndist/\n");
    // build/ holds a tracked file, so git lists its ignored files one by one instead of the folder.
    write(repo, "build/tracked.txt", "committed\n");
    sh(repo, "add", "-f", "build/tracked.txt");
    sh(repo, "commit", "-q", "-m", "tracked build file");

    const wt = await prepareWorkspace(prepare("sess-build", repo), ctx);
    write(wt.cwd, "build/local.json", "the only copy");
    write(wt.cwd, "dist/bundle.js", "x");

    const classified = await classifyIgnored(wt.cwd, []);
    expect(classified.known).toContain("dist/");
    expect(classified.unknown).toContain("build/local.json");

    const result = await inspectWorkspace(inspect(repo, wt.cwd, wt.branch), home, [], cleanup());
    expect(result.blockerCode).toBe("ignored_files");
    expect(result.blocker).toContain("build/local.json");
    expect(result.blocker).not.toContain("dist/");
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

  it("releases anyway when asked: only the worktree goes, the branch and saved work stay", async () => {
    const { repo, home, ctx } = setup(undefined, "cache/\n");
    const wt = await prepareWorkspace(prepare("sess-release", repo), ctx);
    const branch = wt.branch as string;
    const head = sh(wt.cwd, "rev-parse", "HEAD");
    write(wt.cwd, "cache/only-copy.bin", "x");
    write(wt.cwd, "README.md", "edited\n");

    const blocked = await inspectWorkspace(inspect(repo, wt.cwd, branch), home, [], cleanup());
    expect(blocked.blockerCode).toBe("ignored_files");

    const released = await inspectWorkspace(
      inspect(repo, wt.cwd, branch, { reserve: "save", release: true }),
      home,
      [],
      cleanup(),
    );
    expect(released.blocker).toBeNull();
    expect(released.releaseReason).toContain("Ignored files");
    // The tracked edit is saved, not just thrown away.
    expect(released.recovery?.tree).toBeTruthy();

    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: released.recovery, release: true }),
        home,
        undefined,
        [],
        cleanup(),
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);
    expect(sh(repo, "rev-parse", branch)).toBe(head);

    // The saved work is restorable, not just referenced: the edit comes back.
    await recoverCheckout(repo, wt.cwd, "sess", released.recovery as never);
    expect(readFileSync(join(wt.cwd, "README.md"), "utf8")).toBe("edited\n");
  });

  it("saves ignored tool-state folders to the recovery point and releases the worktree (#637)", async () => {
    const { repo, home, ctx } = setup(undefined, "cache/\n");
    const wt = await prepareWorkspace(prepare("sess-tool-state", repo), ctx);
    const branch = wt.branch as string;
    write(wt.cwd, "cache/tool-state.json", '{"only":"copy"}');
    write(wt.cwd, "cache/nested/state.bin", "state");

    // A normal save (not "release anyway") accepts ignored tool state by putting it in the
    // recovery point; no person has to choose it in the inbox.
    const saved = await inspectWorkspace(
      inspect(repo, wt.cwd, branch, { reserve: "save" }),
      home,
      [],
      cleanup(),
    );
    expect(saved.blocker).toBeNull();
    expect(saved.releaseReason).toContain("Ignored files saved to the recovery point");
    const tree = saved.recovery?.tree ?? "";
    expect(tree).toBeTruthy();
    expect(sh(repo, "ls-tree", "-r", "--name-only", tree).trim().split(/\r?\n/)).toContain(
      "cache/tool-state.json",
    );

    // The plain removal then deletes only a checkout whose ignored files are recoverable.
    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: saved.recovery }),
        home,
        undefined,
        [],
        cleanup(),
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);

    // And restoring brings the tool state back.
    await recoverCheckout(repo, wt.cwd, "sess", saved.recovery as never);
    expect(readFileSync(join(wt.cwd, "cache/tool-state.json"), "utf8")).toBe('{"only":"copy"}');
    expect(readFileSync(join(wt.cwd, "cache/nested/state.bin"), "utf8")).toBe("state");
  });

  it("refuses a plain save that would leave ignored tool state unrecoverable without a branch", async () => {
    const { repo, home, ctx } = setup(undefined, "cache/\n");
    const wt = await prepareWorkspace(prepare("sess-tool-nobranch", repo), ctx);
    write(wt.cwd, "cache/tool-state.json", "x");
    const blocked = await inspectWorkspace(
      inspect(repo, wt.cwd, null, { reserve: "save" }),
      home,
      [],
      cleanup(),
    );
    expect(blocked.blockerCode).toBe("ignored_files");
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

describe("a checkout that can be repaired", () => {
  it("closes a missing checkout by pruning its record, never touching the branch", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-missing", repo), ctx);
    const branch = wt.branch as string;
    const head = sh(wt.cwd, "rev-parse", "HEAD");
    rmSync(wt.cwd, { recursive: true, force: true });

    const inspected = await inspectWorkspace(
      inspect(repo, wt.cwd, branch, { reserve: "clean" }),
      home,
      [],
      cleanup(),
    );
    expect(inspected.blocker).toBeNull();
    expect(inspected.missing).toBe(true);
    expect(inspected.recovery?.head).toBe(head);

    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: inspected.recovery }),
        home,
        undefined,
        [],
        cleanup(),
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(sh(repo, "worktree", "list", "--porcelain")).not.toContain(wt.cwd);
    // The branch and its commit stay: only the record was dropped.
    expect(sh(repo, "branch", "--list", branch)).toContain(branch);
    expect(sh(repo, "rev-parse", branch)).toBe(head);
  });

  it("drops a locked record whose folder is gone, keeping the branch and its tip", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-missing-locked", repo), ctx);
    const branch = wt.branch as string;
    const head = sh(wt.cwd, "rev-parse", "HEAD");
    sh(repo, "worktree", "lock", wt.cwd);
    rmSync(wt.cwd, { recursive: true, force: true });

    const inspected = await inspectWorkspace(
      inspect(repo, wt.cwd, branch, { reserve: "clean" }),
      home,
      [],
      cleanup(),
    );
    expect(inspected.blocker).toBeNull();
    expect(inspected.missing).toBe(true);
    expect(inspected.recovery?.head).toBe(head);

    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: inspected.recovery }),
        home,
        undefined,
        [],
        cleanup(),
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(listed(repo).replace(/\\/g, "/")).not.toContain(wt.cwd.replace(/\\/g, "/"));
    // The branch and its commit stay: only the record was dropped.
    expect(sh(repo, "rev-parse", branch)).toBe(head);
  });

  it("ends a managed half-removed orphan as removed, not a permanent refusal (#440)", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-half-orphan", repo), ctx);
    // A commit only this checkout names: its record must survive until it is pinned.
    sh(wt.cwd, "checkout", "-q", "--detach");
    sh(wt.cwd, "commit", "-q", "--allow-empty", "-m", "detached work");
    const detached = sh(wt.cwd, "rev-parse", "HEAD");
    halfDelete(wt.cwd);

    const inspected = await inspectWorkspace(
      inspect(repo, wt.cwd, wt.branch, { reserve: "clean" }),
      home,
      [],
      cleanup(),
    );
    expect(inspected.blocker).toBeNull();
    expect(inspected.missing).toBe(true);

    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: inspected.recovery }),
        home,
        undefined,
        [],
        cleanup(),
      ),
    ).resolves.toMatchObject({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);
    sh(repo, "reflog", "expire", "--expire=now", "--all");
    sh(repo, "gc", "--prune=now");
    expect(sh(repo, "cat-file", "-t", detached)).toBe("commit");
  });

  it("pins the admin HEAD and index of a missing checkout before dropping it (#439)", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-missing-index", repo), ctx);
    const branch = wt.branch as string;
    // A staged change that exists only in this checkout's index.
    write(wt.cwd, "staged.txt", "staged only\n");
    sh(wt.cwd, "add", "staged.txt");
    const indexTree = sh(wt.cwd, "write-tree");
    rmSync(wt.cwd, { recursive: true, force: true });

    const inspected = await inspectWorkspace(
      inspect(repo, wt.cwd, branch, { reserve: "clean" }),
      home,
      [],
      cleanup(),
    );
    expect(inspected.missing).toBe(true);
    expect(inspected.recovery?.index).toBe(indexTree);
    expect(inspected.recovery?.tree).toBe(indexTree);

    // The tree is pinned under the session's recovery refs, so gc can't take it.
    sh(repo, "gc", "--prune=now");
    expect(sh(repo, "cat-file", "-t", indexTree)).toBe("tree");
  });

  it("keeps a lock on a live checkout, and unlocks it only for an explicit release", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-locked", repo), ctx);
    sh(repo, "worktree", "lock", wt.cwd);
    // A live lock is the owner's (a drive kept offline on purpose): never unlocked silently.
    const inspected = await inspectWorkspace(inspect(repo, wt.cwd, wt.branch), home, [], cleanup());
    expect(inspected.blockerCode).toBe("locked");
    await expect(
      removeWorkspace(remove(repo, wt.cwd), home, undefined, [], cleanup()),
    ).rejects.toMatchObject({ code: "worktree_locked" });
    expect(existsSync(wt.cwd)).toBe(true);

    // Release anyway unlocks it and removes only the worktree.
    await expect(
      removeWorkspace(remove(repo, wt.cwd, { force: true }), home, undefined, [], cleanup()),
    ).resolves.toMatchObject({ removed: true });
    expect(existsSync(wt.cwd)).toBe(false);
  });

  it("names a nested checkout, then prunes only its own stale record (#436)", async () => {
    const { repo, home, ctx } = setup();
    const outer = await prepareWorkspace(prepare("sess-outer", repo), ctx);
    const inner = join(outer.cwd, "inner");
    sh(repo, "worktree", "add", "-q", "--no-track", "-b", "inner-branch", inner);
    // Another worktree whose folder is gone too: its record (and its index) must survive.
    const other = await prepareWorkspace(prepare("sess-other", repo), ctx);
    write(other.cwd, "staged.txt", "staged only\n");
    sh(other.cwd, "add", "staged.txt");
    const otherAdmin = sh(other.cwd, "rev-parse", "--absolute-git-dir");

    const blocked = await inspectWorkspace(
      inspect(repo, outer.cwd, outer.branch),
      home,
      [],
      cleanup(),
    );
    expect(blocked.blockerCode).toBe("nested");
    // Git reports forward slashes; the message keeps what it reported.
    expect(blocked.blocker?.replace(/\\/g, "/")).toContain(inner.replace(/\\/g, "/"));

    rmSync(inner, { recursive: true, force: true });
    rmSync(other.cwd, { recursive: true, force: true });
    const pruned = await inspectWorkspace(
      inspect(repo, outer.cwd, outer.branch),
      home,
      [],
      cleanup(),
    );
    expect(pruned.blocker).toBeNull();
    expect(listed(repo).replace(/\\/g, "/")).not.toContain(inner.replace(/\\/g, "/"));
    // Never a repo-wide prune: the other missing registration and its index are still there.
    expect(listed(repo).replace(/\\/g, "/")).toContain(other.cwd.replace(/\\/g, "/"));
    expect(existsSync(join(otherAdmin, "index"))).toBe(true);
  });

  it("Release anyway still stops for hidden git state", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-gitstate", repo), ctx);
    write(sh(wt.cwd, "rev-parse", "--absolute-git-dir"), "index.lock", "");
    const result = await inspectWorkspace(
      inspect(repo, wt.cwd, wt.branch, { release: true, reserve: "save" }),
      home,
      [],
      cleanup(),
    );
    expect(result.blockerCode).toBe("git_state");
    expect(result.blocker).toContain("Git operation");
  });

  it("does not release a branchless checkout with changes it can't save", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-nobranch", repo), ctx);
    write(wt.cwd, "README.md", "edited\n");
    const result = await inspectWorkspace(
      inspect(repo, wt.cwd, null, { release: true, reserve: "save" }),
      home,
      [],
      cleanup(),
    );
    expect(result.blockerCode).toBe("branch_changed");
    expect(result.blocker).toContain("no branch to save");
  });

  it("releases a worktree without its branch or commits", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-keep-branch", repo), ctx);
    const branch = wt.branch as string;
    write(wt.cwd, "work.txt", "done\n");
    sh(wt.cwd, "add", "-A");
    sh(wt.cwd, "commit", "-q", "-m", "work");
    const head = sh(wt.cwd, "rev-parse", "HEAD");

    await expect(
      removeWorkspace(remove(repo, wt.cwd, { force: true }), home, undefined, [], cleanup()),
    ).resolves.toMatchObject({ removed: true });
    expect(sh(repo, "rev-parse", branch)).toBe(head);
  });
});

describe("a forced release", () => {
  it("re-checks the saved snapshot, so late changes are never deleted unreported (#435)", async () => {
    const { repo, home, ctx } = setup();
    const wt = await prepareWorkspace(prepare("sess-late", repo), ctx);
    write(wt.cwd, "README.md", "saved edit\n");
    const inspected = await inspectWorkspace(
      inspect(repo, wt.cwd, wt.branch, { reserve: "save" }),
      home,
      [],
      cleanup(),
    );
    expect(inspected.recovery?.tree).toBeTruthy();

    // Written after the snapshot: the forced release must not delete it silently.
    write(wt.cwd, "late.txt", "late\n");
    await expect(
      removeWorkspace(
        remove(repo, wt.cwd, { expected: inspected.recovery, force: true, release: true }),
        home,
        undefined,
        [],
        cleanup(),
      ),
    ).rejects.toMatchObject({ code: "workspace_changed" });
    expect(readFileSync(join(wt.cwd, "late.txt"), "utf8")).toBe("late\n");
    expect(readFileSync(join(wt.cwd, "README.md"), "utf8")).toBe("saved edit\n");
  });
});

describe("freeing a worktree's tools", () => {
  it("closes its terminals and the sessions' browsers, and counts them", async () => {
    const closed: string[] = [];
    const result = await freeWorkspace("/wt/demo/s1", ["s1", "s2"], {
      terminals: { closeUnder: async () => 2 },
      browser: {
        has: (id) => id === "s1",
        closeSession: async (id) => {
          closed.push(id);
        },
      },
      supervisor: { killUnder: async () => undefined },
    });
    expect(result).toEqual({ terminals: 2, browsers: 1 });
    expect(closed).toEqual(["s1"]);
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
    expect(unpushed.blocker).toContain("1 commit is not on origin");
    expect(unpushed.blocker).toContain("work");
    expect(unpushed.blocker).toContain("HEAD is detached");
    expect(unpushed.blockerCode).toBe("branch_changed");
    expect(unpushed.trackedChanges).toBe(false);

    write(wt.cwd, "README.md", "edited\n");
    const dirty = await inspectWorkspace(inspect(repo, wt.cwd, branch), home, [], cleanup());
    expect(dirty.blocker).toContain("tracked files have uncommitted changes: README.md");
    expect(dirty.blockerCode).toBe("branch_changed");
    expect(dirty.trackedChanges).toBe(true);
  });
});
