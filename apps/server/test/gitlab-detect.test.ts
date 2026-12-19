import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runTool } from "../src/services/exec";
import { gitlabHostsFromEnv, isGitLabHost, parseGitLabRemote } from "../src/services/gitlab/detect";
import { detectProject } from "../src/services/projects/detect";
import { removeTree } from "./support/remove-tree";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) removeTree(dir);
});

function repoWithOrigin(origin: string): string {
  const dir = mkdtempSync(join(tmpdir(), "codeden-gitlab-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-b", "main", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", origin]);
  return dir;
}

describe("GitLab remote detection", () => {
  it("parses gitlab.com remotes in every common form, nested subgroups included", () => {
    for (const url of [
      "https://gitlab.com/group/sub/repo.git",
      "https://gitlab.com/group/sub/repo",
      "git@gitlab.com:group/sub/repo.git",
      "ssh://git@gitlab.com/group/sub/repo.git",
      "ssh://git@gitlab.com:2222/group/sub/repo.git",
    ]) {
      expect(parseGitLabRemote(url)).toEqual({ host: "gitlab.com", path: "group/sub/repo" });
    }
  });

  it("ignores credentials in the remote", () => {
    const parsed = parseGitLabRemote("https://user:glpat-secret@gitlab.com/group/repo.git");
    expect(parsed).toEqual({ host: "gitlab.com", path: "group/repo" });
    expect(JSON.stringify(parsed)).not.toContain("glpat");
  });

  it("knows self-hosted hosts by name or configuration", () => {
    expect(parseGitLabRemote("https://gitlab.example.com/team/app.git")).toEqual({
      host: "gitlab.example.com",
      path: "team/app",
    });
    // A host that does not name gitlab needs to be configured.
    expect(parseGitLabRemote("https://git.example.com/team/app.git")).toBeNull();
    expect(parseGitLabRemote("https://git.example.com/team/app.git", ["git.example.com"])).toEqual({
      host: "git.example.com",
      path: "team/app",
    });
    expect(isGitLabHost("GitLab.Example.com:8443")).toBe(true);
    expect(isGitLabHost("example.com", ["example.com"])).toBe(true);
    expect(isGitLabHost("example.com")).toBe(false);
  });

  it("reads configured hosts from the environment", () => {
    expect(gitlabHostsFromEnv({ CODEDEN_GITLAB_HOSTS: "git.example.com, Code.Example " })).toEqual([
      "git.example.com",
      "code.example",
    ]);
    expect(gitlabHostsFromEnv({})).toEqual([]);
  });

  it("rejects non-GitLab and malformed remotes", () => {
    for (const url of [
      "https://github.com/octo/app.git",
      "git@github.com:octo/app.git",
      "https://gitlab.com/only-a-namespace",
      "file:///C:/repos/app",
      "",
      "not a url",
    ]) {
      expect(parseGitLabRemote(url)).toBeNull();
    }
  });

  it("detects a GitLab origin on a project folder", async () => {
    const dir = repoWithOrigin("https://gitlab.com/group/sub/repo.git");
    const detected = await detectProject(runTool, dir);
    expect(detected.gitlab).toEqual({
      host: "gitlab.com",
      path: "group/sub/repo",
      remoteUrl: "https://gitlab.com/group/sub/repo.git",
      defaultBranch: "main",
    });
    // GitHub stays what it was: additive detection, not a new project kind.
    expect(detected.github).toBeNull();
  });

  it("leaves gitlab null for a GitHub origin", async () => {
    const dir = repoWithOrigin("https://github.com/octo/app.git");
    const detected = await detectProject(runTool, dir);
    expect(detected.gitlab).toBeNull();
    expect(detected.github?.owner).toBe("octo");
  });
});
