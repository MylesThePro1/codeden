import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasGitFolderPart,
  isGitFolderName,
  staysInsideOutsideGit,
} from "../src/harden/real-path-guard";
import { AgentConfigService } from "../src/services/agent-config/agent-config-service";
import { AgentConfigFiles } from "../src/services/agent-config/files";
import { ServiceError } from "../src/services/errors";
import { visionOf } from "../src/services/factory/context";
import { readVision } from "../src/services/factory/vision";
import { inspectProjectConfig } from "../src/services/projects/project-config";
import type { ProjectService } from "../src/services/projects/project-service";
import { applyStarterSnippet } from "../src/services/projects/project-type";
import type { RunnerPort } from "../src/services/runner-port";
import type { SessionRepo } from "../src/services/sessions/repo";
import { removeTree } from "./support/remove-tree";

let dir: string;
let home: string;
let project: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-resolved-paths-"));
  home = join(dir, "home");
  project = join(dir, "project");
  mkdirSync(home);
  mkdirSync(project);
});

afterEach(() => removeTree(dir));

const code = (fn: () => unknown) => {
  try {
    fn();
    return "ok";
  } catch (error) {
    return error instanceof ServiceError ? error.code : String(error);
  }
};

const link = (target: string, path: string) => {
  try {
    symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch {
    return false;
  }
};

describe("resolved file paths", () => {
  it("recognises Windows names for .git and refuses unresolved escapes", () => {
    for (const part of [".git", ".GIT", ".git.", ".git ", "GIT~1", "gi1a2b~1"]) {
      expect(isGitFolderName(part), part).toBe(true);
    }
    expect(hasGitFolderPart("nested/.git./config")).toBe(true);
    expect(hasGitFolderPart(".github/workflows")).toBe(false);
    expect(staysInsideOutsideGit(project, join(project, "missing", "notes.md"))).toBe(true);
    expect(staysInsideOutsideGit(project, join(project, ".git.", "config"))).toBe(false);
    expect(staysInsideOutsideGit(project, join(project, "GIT~1", "config"))).toBe(false);
    expect(staysInsideOutsideGit(project, join(project, "a".repeat(5000)))).toBe(false);

    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.md"), "secret");
    const broken = join(project, "broken.md");
    try {
      symlinkSync(join(outside, "missing.md"), broken);
    } catch {
      return;
    }
    expect(staysInsideOutsideGit(project, join(project, "broken.md"))).toBe(false);
    if (link(outside, join(project, "escape"))) {
      expect(staysInsideOutsideGit(project, join(project, "escape", "secret.md"))).toBe(false);
    }
  });

  it("refuses project config and vision files reached through links", () => {
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "project.json"), "{}");
    writeFileSync(join(outside, "VISION.md"), "## Goals\n- secret\n");
    if (!link(outside, join(project, ".codeden"))) return;

    expect(code(() => inspectProjectConfig(project))).toBe("path_outside_root");
    expect(
      code(() => applyStarterSnippet(project, '{"checks":["test"]}', { replaceChecks: true })),
    ).toBe("path_outside_root");
    const visionProject = { id: "p", path: project, visionPath: ".codeden/VISION.md" } as Project;
    expect(code(() => readVision(visionProject))).toBe("invalid_vision_path");
    expect(visionOf(visionProject)).toMatchObject({
      exists: false,
      parsed: { protectedAreas: { globs: ["**"] } },
    });
  });

  it("does not scan, list or open references that escape their root", () => {
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "secret");
    writeFileSync(join(outside, "leaked.md"), "leaked");
    writeFileSync(join(project, "CLAUDE.md"), "- [Notes](notes.md)\n");
    const linked = join(project, "notes.md");
    try {
      symlinkSync(join(outside, "secret.txt"), linked);
    } catch {
      return;
    }

    const files = new AgentConfigFiles(
      (loc) => (loc.root === "home" ? home : project),
      join(dir, "backups"),
      () => true,
    );
    expect(code(() => files.read({ root: "project", projectId: "p", path: "notes.md" }))).toBe(
      "path_outside_root",
    );

    const service = new AgentConfigService({
      home,
      projects: { get: () => ({ id: "p", path: project }) } as unknown as ProjectService,
      repo: {} as SessionRepo,
      backupDir: join(dir, "agent-backups"),
      disabledHooksFile: join(dir, "disabled-hooks.json"),
      mcpProxyUrl: () => null,
      runner: {} as RunnerPort,
      reportedCommands: () => null,
    });
    const listed = service.list({ projectId: "p" }).files;
    expect(listed.some((f) => f.kind === "reference" && f.path.includes("leaked"))).toBe(false);
    expect(listed.some((f) => f.kind === "reference" && f.path === "notes.md")).toBe(false);
  });

  it("opens references only under the root they were listed under", () => {
    const nestedProject = join(home, "code", "proj");
    mkdirSync(nestedProject, { recursive: true });
    writeFileSync(join(home, "secret.txt"), "secret");
    writeFileSync(join(nestedProject, "CLAUDE.md"), "- [Notes](notes.md)\n");
    try {
      symlinkSync(join(home, "secret.txt"), join(nestedProject, "notes.md"));
    } catch {
      return;
    }
    const service = new AgentConfigService({
      home,
      projects: { get: () => ({ id: "p", path: nestedProject }) } as unknown as ProjectService,
      repo: {} as SessionRepo,
      backupDir: join(dir, "agent-backups"),
      disabledHooksFile: join(dir, "disabled-hooks.json"),
      mcpProxyUrl: () => null,
      runner: {} as RunnerPort,
      reportedCommands: () => null,
    });
    expect(
      code(() => service.files.read({ root: "home", projectId: "p", path: "code/proj/notes.md" })),
    ).toBe("path_not_allowed");
    expect(
      code(() => service.files.read({ root: "project", projectId: "p", path: "notes.md" })),
    ).toBe("path_outside_root");
  });

  it("refuses MCP config files linked out of their folder", () => {
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, ".mcp.json"), '{"mcpServers":{}}\n');
    if (!link(outside, join(project, ".mcp.json"))) return;
    const service = new AgentConfigService({
      home,
      projects: { get: () => ({ id: "p", path: project }) } as unknown as ProjectService,
      repo: {} as SessionRepo,
      backupDir: join(dir, "agent-backups"),
      disabledHooksFile: join(dir, "disabled-hooks.json"),
      mcpProxyUrl: () => null,
      runner: {} as RunnerPort,
      reportedCommands: () => null,
    });
    const target = { provider: "claude", scope: "project", projectId: "p" } as const;
    const spec = { type: "stdio" as const, command: "node", args: ["server.js"] };
    expect(code(() => service.mcpList("p"))).toBe("path_outside_root");
    expect(code(() => service.mcpUpsert({ ...target, name: "x", spec }))).toBe("path_outside_root");
    expect(readFileSync(join(outside, ".mcp.json"), "utf8")).toBe('{"mcpServers":{}}\n');
  });
});
