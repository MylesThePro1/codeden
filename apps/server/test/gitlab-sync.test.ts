import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type Exec, runTool } from "../src/services/exec";
import { GitLabService } from "../src/services/gitlab/gitlab-service";
import { Glab, parseGlabAuthJson, parseGlabAuthText } from "../src/services/gitlab/glab";
import { removeTree } from "./support/remove-tree";

const fixture = fileURLToPath(new URL("./support/fake-glab.mjs", import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTree(dir);
});

/** Runs the fake glab script for `glab`, the real tool for everything else (git). */
function fakeGlab(extraEnv: NodeJS.ProcessEnv = {}): Exec {
  return (command, args, opts) =>
    command === "glab"
      ? runTool(process.execPath, [fixture, ...args], { ...opts, env: extraEnv })
      : runTool(command, args, opts);
}

const glabMissing: Exec = (command, args, opts) =>
  command === "glab"
    ? Promise.resolve({
        code: null,
        stdout: "",
        stderr: "",
        notFound: true,
        timedOut: false,
        path: null,
      })
    : runTool(command, args, opts);

function project(origin: string): { id: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "codeden-gitlab-sync-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-b", "main", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", origin]);
  return { id: "p1", path: dir };
}

function serviceFor(origin: string, exec: Exec = fakeGlab()): GitLabService {
  const target = project(origin);
  return new GitLabService({
    glab: new Glab({ exec }),
    projects: () => [target],
    exec,
    env: {},
  });
}

describe("GitLab read sync through glab", () => {
  it("reports the login glab owns, without a token", async () => {
    const connection = await serviceFor("https://gitlab.com/group/sub/repo.git").connection();
    expect(connection).toEqual({
      connected: true,
      hosts: [{ host: "gitlab.com", login: "alice" }],
      message: null,
    });
    expect(JSON.stringify(connection)).not.toMatch(/glpat|token/i);
  });

  it("reads older glab's text report, without ever asking for the token", () => {
    expect(
      parseGlabAuthJson('{"hosts":[{"host":"gitlab.com","state":"success","login":"alice"}]}'),
    ).toEqual([{ host: "gitlab.com", login: "alice" }]);
    expect(
      parseGlabAuthText(
        "gitlab.com\n  ✓ Logged in to gitlab.com as alice (keyring)\n  - Token: glpat-****",
      ),
    ).toEqual([{ host: "gitlab.com", login: "alice" }]);
    expect(parseGlabAuthText("No authentication configured for gitlab.com")).toEqual([]);
  });

  it("maps issues, merge requests and head pipeline checks", async () => {
    const service = serviceFor("https://gitlab.com/group/sub/repo.git");
    const synced = await service.sync("p1");
    expect(synced.repo).toMatchObject({ host: "gitlab.com", path: "group/sub/repo" });
    expect(synced.sync?.lastError).toBeNull();

    expect(synced.issues).toHaveLength(1);
    expect(synced.issues[0]).toMatchObject({
      number: 3,
      state: "open",
      title: "The widget breaks",
      labels: ["bug"],
      author: "bob",
      comments: 2,
      url: "https://gitlab.com/group/sub/repo/-/issues/3",
      sessionIds: [],
    });

    const [fixed, risky] = synced.mergeRequests;
    expect(fixed).toMatchObject({
      id: "p1:7",
      number: 7,
      prState: "open",
      state: "opened",
      mergeStatus: "mergeable",
      mergeable: "mergeable",
      sourceBranch: "fix/widget",
      targetBranch: "main",
      headSha: "abc123",
    });
    expect(fixed?.checks.state).toBe("success");
    expect(fixed?.checks.checks[0]).toMatchObject({
      name: "pipeline #9",
      status: "completed",
      conclusion: "success",
    });

    expect(risky).toMatchObject({ number: 8, prState: "draft", mergeable: "conflicting" });
    expect(risky?.checks.state).toBe("failure");
    expect(risky?.checks.checks[0]?.conclusion).toBe("failure");

    // The last read is served without calling GitLab again.
    expect((await service.get("p1")).mergeRequests).toHaveLength(2);
  });

  it("names a missing glab login", async () => {
    const service = serviceFor(
      "https://gitlab.com/group/sub/repo.git",
      fakeGlab({ FAKE_GLAB_LOGGED_OUT: "1" }),
    );
    await expect(service.sync("p1")).rejects.toMatchObject({ code: "gitlab_not_connected" });
    await expect(service.sync("p1")).rejects.toThrow(/glab auth login/);
  });

  it("names a missing glab", async () => {
    const service = serviceFor("https://gitlab.com/group/sub/repo.git", glabMissing);
    await expect(service.sync("p1")).rejects.toMatchObject({ code: "glab_not_installed" });
    expect(await service.connection()).toMatchObject({ connected: false });
  });

  it("refuses a project whose origin is not GitLab", async () => {
    const service = serviceFor("https://github.com/octo/app.git");
    await expect(service.sync("p1")).rejects.toMatchObject({ code: "not_gitlab" });
  });
});
