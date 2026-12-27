import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { agentSessionOptions } from "../src/session-env";

const options = (extra: Partial<SessionOptions> = {}) => ({ ...extra }) as SessionOptions;

describe("agentSessionOptions", () => {
  it("adds CI and a git editor that never opens", () => {
    expect(agentSessionOptions(options(), {}).env).toEqual({ CI: "true", GIT_EDITOR: "true" });
  });

  it("keeps the user's CI but not their git editor", () => {
    const env = agentSessionOptions(options(), { CI: "false", GIT_EDITOR: "code --wait" }).env;
    expect(env).toEqual({ CI: "false", GIT_EDITOR: "true" });
  });

  it("still blocks the editor when the project turns CI off", () => {
    expect(agentSessionOptions(options({ ciEnv: false }), {}).env).toEqual({ GIT_EDITOR: "true" });
  });

  it("lets the server's own values win", () => {
    const env = agentSessionOptions(options({ env: { CI: "0", GIT_EDITOR: "given" } }), {}).env;
    expect(env).toEqual({ CI: "0", GIT_EDITOR: "given" });
  });

  it("stops git using the configured editor for a commit without a message", () => {
    const dir = mkdtempSync(join(tmpdir(), "codeden-editor-"));
    const id = [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
    ];
    const git = (...args: string[]) =>
      execFileSync("git", [...id, "-c", "core.editor=false", ...args], {
        cwd: dir,
        env: { ...process.env, ...agentSessionOptions(options(), {}).env },
        encoding: "utf8",
        stdio: "pipe",
      });
    try {
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "first");
      git("commit", "-q", "--amend", "--allow-empty");
      expect(git("log", "-1", "--format=%s").trim()).toBe("first");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
