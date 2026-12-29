import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunnerCommandOf } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { parseStashList, stash } from "../src/git/ops";
import { makeRepo, removeDir, write } from "./helpers";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0).reverse()) removeDir(dir);
});

/** A `git.stash` command for `cwd`. */
function cmd(
  action: RunnerCommandOf<"git.stash">["action"],
  cwd: string,
  extra?: Partial<RunnerCommandOf<"git.stash">>,
): RunnerCommandOf<"git.stash"> {
  return { name: "git.stash", cwd, action, ...extra };
}

describe("git.stash", () => {
  it("parses `git stash list` output", () => {
    const out =
      "stash@{0}\0abc123\0On main: my message\0" +
      "2026-01-02T03:04:05Z\n" +
      "stash@{1}\0def456\0WIP on main: a.txt\0" +
      "2026-01-02T03:05:05Z\n";
    expect(parseStashList(out)).toEqual([
      {
        index: 0,
        sha: "abc123",
        message: "On main: my message",
        createdAt: "2026-01-02T03:04:05.000Z",
      },
      {
        index: 1,
        sha: "def456",
        message: "WIP on main: a.txt",
        createdAt: "2026-01-02T03:05:05.000Z",
      },
    ]);
  });

  it("pushes uncommitted changes (tracked and untracked) into a stash with an optional message", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    write(dir, "README.md", "# changed\n");
    write(dir, "new.txt", "new\n");
    const r = await stash(cmd("push", dir, { message: "my stash" }));
    expect(r.stashes).toHaveLength(1);
    expect(r.stashes[0]?.index).toBe(0);
    expect(r.stashes[0]?.message).toContain("my stash");
    expect(r.nothingToStash).toBeUndefined();
    // The untracked file went into the stash too, so the working tree is clean.
    expect(existsSync(join(dir, "new.txt"))).toBe(false);
  });

  it("reports nothing to stash on a clean working tree", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    const r = await stash(cmd("push", dir));
    expect(r).toEqual({ stashes: [], nothingToStash: true });
  });

  it("lists stashes newest first", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    write(dir, "README.md", "# changed\n");
    await stash(cmd("push", dir, { message: "one" }));
    write(dir, "README.md", "# changed again\n");
    await stash(cmd("push", dir, { message: "two" }));
    const r = await stash(cmd("list", dir));
    expect(r.stashes.map((s) => s.index)).toEqual([0, 1]);
    expect(r.stashes.map((s) => s.message)).toContain("On main: one");
    expect(r.stashes.map((s) => s.message)).toContain("On main: two");
    expect(r.stashes[0]?.createdAt).not.toBe("");
  });

  it("pop restores the changes and removes the stash", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    write(dir, "README.md", "# changed\n");
    write(dir, "new.txt", "new\n");
    await stash(cmd("push", dir, { message: "m" }));
    const r = await stash(cmd("pop", dir, { index: 0 }));
    expect(r.stashes).toEqual([]);
    expect(readFileSync(join(dir, "new.txt"), "utf8")).toBe("new\n");
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain("# changed");
  });

  it("apply restores the changes and keeps the stash", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    write(dir, "README.md", "# changed\n");
    write(dir, "new.txt", "new\n");
    await stash(cmd("push", dir, { message: "m" }));
    const r = await stash(cmd("apply", dir, { index: 0 }));
    expect(r.stashes).toHaveLength(1);
    expect(readFileSync(join(dir, "new.txt"), "utf8")).toBe("new\n");
  });

  it("drop removes the stash without touching the working tree", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    write(dir, "new.txt", "new\n");
    await stash(cmd("push", dir, { message: "m" }));
    const r = await stash(cmd("drop", dir, { index: 0 }));
    expect(r.stashes).toEqual([]);
    expect(existsSync(join(dir, "new.txt"))).toBe(false);
  });

  it("refuses an out-of-range stash index, and pop/apply/drop need an index", async () => {
    const dir = makeRepo();
    dirs.push(dir);
    await expect(stash(cmd("pop", dir, { index: 3 }))).rejects.toMatchObject({
      code: "stash_index_out_of_range",
    });
    await expect(stash(cmd("apply", dir, { index: 0 }))).rejects.toMatchObject({
      code: "stash_index_out_of_range",
    });
    await expect(stash(cmd("drop", dir))).rejects.toMatchObject({ code: "invalid_argument" });
  });
});
