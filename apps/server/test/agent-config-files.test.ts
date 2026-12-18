import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentConfigFiles } from "../src/services/agent-config/files";
import { removeTree } from "./support/remove-tree";

let dir: string;
let home: string;
let project: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-agent-config-"));
  home = join(dir, "home");
  project = join(dir, "proj");
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  mkdirSync(project);
});

afterEach(() => removeTree(dir));

const files = () =>
  new AgentConfigFiles(
    (loc) => (loc.root === "home" ? home : loc.root === "project" ? project : join(dir, "memory")),
    join(dir, "backups"),
  );

const code = (fn: () => unknown) => {
  try {
    fn();
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};

describe("agent config file paths", () => {
  it("matches an allowed location by the resolved path, and never .git", () => {
    const f = files();
    expect(code(() => f.write({ root: "home", path: ".claude/CLAUDE.md" }, "# hi"))).toBe("ok");
    // NTFS does not tell `.GIT` from `.git`.
    expect(code(() => f.write({ root: "home", path: ".claude/skills/s/.GIT/hooks/x" }, "x"))).toBe(
      "path_not_allowed",
    );
    // A link named like a skill does not make an arbitrary file an allowed one.
    symlinkSync(join(home, ".claude"), join(home, ".claude", "skills", "link"), "junction");
    expect(
      code(() => f.write({ root: "home", path: ".claude/skills/link/settings.json" }, "x")),
    ).toBe("path_not_allowed");
    mkdirSync(join(home, ".claude", ".git"), { recursive: true });
    symlinkSync(
      join(home, ".claude", ".git"),
      join(home, ".claude", "skills", "gitlink"),
      "junction",
    );
    expect(code(() => f.write({ root: "home", path: ".claude/skills/gitlink/hooks/x" }, "x"))).toBe(
      "path_not_allowed",
    );
  });
});
