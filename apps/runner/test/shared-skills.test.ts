import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SHARED_SKILL_MARKER, syncSharedSkills } from "../src/workspace/shared-skills";
import { makeRepo, removeDir, sh, tempDir, write } from "./helpers";

const skill = (name: string, content = `---\nname: ${name}\ndescription: "x"\n---\nBody\n`) => ({
  name,
  content,
});

describe("a group's shared skills in a workspace (#199)", () => {
  const dirs: string[] = [];
  const repo = () => {
    const dir = makeRepo();
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    while (dirs.length > 0) removeDir(dirs.pop() as string);
  });

  it("writes native skill files that git never sees", async () => {
    const cwd = repo();
    const done = await syncSharedSkills(cwd, [".claude/skills"], [skill("release-notes")]);
    expect(done.written).toEqual(["release-notes"]);
    const folder = join(cwd, ".claude", "skills", "release-notes");
    expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toContain("name: release-notes");
    expect(readFileSync(join(folder, ".gitignore"), "utf8")).toBe("*\n");
    expect(existsSync(join(folder, SHARED_SKILL_MARKER))).toBe(true);
    // Hidden from git, so checkpoints, diffs and pull requests never carry it.
    expect(sh(cwd, "status", "--porcelain")).toBe("");
  });

  it("keeps a project's own skill of the same name", async () => {
    const cwd = repo();
    write(cwd, ".claude/skills/release-notes/SKILL.md", "the project's own");
    const done = await syncSharedSkills(cwd, [".claude/skills"], [skill("release-notes")]);
    expect(done.skipped).toEqual(["release-notes"]);
    expect(readFileSync(join(cwd, ".claude", "skills", "release-notes", "SKILL.md"), "utf8")).toBe(
      "the project's own",
    );
  });

  it("removes only its own stale copies, never a committed skill", async () => {
    const cwd = repo();
    write(cwd, ".claude/skills/committed/SKILL.md", "committed");
    sh(cwd, "add", "-A");
    sh(cwd, "commit", "-q", "-m", "the project's skill");
    await syncSharedSkills(cwd, [".claude/skills"], [skill("release-notes"), skill("committed")]);
    const done = await syncSharedSkills(cwd, [".claude/skills"], []);
    expect(done.removed).toEqual(["release-notes"]);
    expect(existsSync(join(cwd, ".claude", "skills", "release-notes"))).toBe(false);
    expect(existsSync(join(cwd, ".claude", "skills", "committed", "SKILL.md"))).toBe(true);
  });

  it("never writes through a link that leaves the workspace", async () => {
    const cwd = repo();
    const outside = tempDir("codeden-outside-");
    dirs.push(outside);
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    symlinkSync(
      outside,
      join(cwd, ".claude", "skills"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const done = await syncSharedSkills(cwd, [".claude/skills"], [skill("release-notes")]);
    expect(done.blocked).toEqual([".claude/skills"]);
    expect(existsSync(join(outside, "release-notes"))).toBe(false);
  });
});
