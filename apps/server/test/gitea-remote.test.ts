import { describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "../src/services/exec";
import { configuredLogins, matchGiteaRemote } from "../src/services/gitea/remote";
import { detectProject } from "../src/services/projects/detect";

/** A configured Gitea server (no CLI needed): the remote decides owner/repo, the login the URL. */

const login = (url: string, sshHost: string | null = null) => ({
  name: url,
  url,
  sshHost,
  user: null,
  isDefault: false,
});

describe("matching a Gitea remote", () => {
  it("matches https remotes on the login's host, port and sub-path", () => {
    const logins = [login("https://git.example.com"), login("https://example.com/git")];
    expect(matchGiteaRemote("https://git.example.com/acme/app.git", logins)).toEqual({
      owner: "acme",
      repo: "app",
      serverUrl: "https://git.example.com",
      login: "https://git.example.com",
    });
    expect(matchGiteaRemote("https://example.com/git/acme/app.git", logins)?.serverUrl).toBe(
      "https://example.com/git",
    );
    // The same host on another port is another server.
    expect(matchGiteaRemote("https://git.example.com:3000/acme/app.git", logins)).toBeNull();
  });

  it("matches scp and ssh remotes through the login's ssh host", () => {
    const logins = [login("https://git.example.com", "ssh.example.com")];
    expect(matchGiteaRemote("git@ssh.example.com:acme/app.git", logins)).toMatchObject({
      owner: "acme",
      repo: "app",
    });
    expect(
      matchGiteaRemote("ssh://git@ssh.example.com:2222/acme/app.git", [
        login("https://git.example.com", "ssh.example.com:2222"),
      ]),
    ).toMatchObject({ owner: "acme", repo: "app" });
  });

  it("never claims a remote on another host", () => {
    const logins = [login("https://git.example.com")];
    expect(matchGiteaRemote("https://github.com/acme/app.git", logins)).toBeNull();
    expect(matchGiteaRemote("git@evil.example:acme/app.git", logins)).toBeNull();
  });

  it("knows the public instances and hosts from settings", () => {
    const logins = configuredLogins(["git.internal:3000"]);
    expect(logins.map((l) => l.url)).toEqual([
      "https://gitea.com",
      "https://codeberg.org",
      "https://git.internal:3000",
    ]);
    expect(matchGiteaRemote("https://codeberg.org/acme/app", logins)?.serverUrl).toBe(
      "https://codeberg.org",
    );
    expect(matchGiteaRemote("https://git.internal:3000/acme/app", logins)?.serverUrl).toBe(
      "https://git.internal:3000",
    );
  });
});

describe("detecting a Gitea project", () => {
  const result = (stdout: string, code = 0): ExecResult => ({
    code,
    stdout,
    stderr: "",
    notFound: false,
    timedOut: false,
    path: "git",
  });
  const exec: Exec = async (_command, args) => {
    if (args.includes("rev-parse") && args.includes("--show-toplevel")) return result("/repo\n");
    if (args.includes("remote")) return result("https://git.example.com/acme/app.git\n");
    if (args.includes("symbolic-ref")) return result("main\n");
    return result("", 1);
  };
  const matcher = async (remote: string) =>
    matchGiteaRemote(remote, [login("https://git.example.com")]);

  it("suggests Gitea coordinates beside a GitHub detection", async () => {
    const detected = await detectProject(exec, "/repo", { gitea: matcher });
    expect(detected.github).toBeNull();
    expect(detected.gitea).toMatchObject({
      owner: "acme",
      repo: "app",
      remoteUrl: "https://git.example.com/acme/app.git",
      serverUrl: "https://git.example.com",
      defaultBranch: "main",
      forge: "gitea",
    });
  });

  it("leaves a plain git remote local", async () => {
    const detected = await detectProject(exec, "/repo", {
      gitea: async () => null,
    });
    expect(detected.github).toBeNull();
    expect(detected.gitea).toBeUndefined();
  });
});
