import { describe, expect, it } from "vitest";
import { classifyCommand, type RiskContext } from "../src/policy/risk";

/**
 * git push --exec and --receive-pack name the program git runs as the push's receive-pack side;
 * for a local-path remote it runs on this machine. Ported from ryanthabot/coden #273.
 */
const ctx: RiskContext = {
  cwd: "/work/repo",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  shell: "posix",
  codedenHome: "/home/me/.codeden",
};

describe("git push --exec and --receive-pack", () => {
  it("judges the program they name in both forms", () => {
    for (const command of [
      "git push --exec='rm -rf /other' origin HEAD",
      "git push --exec 'rm -rf /other' origin HEAD",
      "git push --receive-pack='rm -rf /other' origin HEAD",
      "git push --receive-pack 'rm -rf /other' origin HEAD",
    ]) {
      expect(classifyCommand(command, ctx).risky, command).toBe(true);
    }
  });

  it("keeps a push of the session's own branch safe with a harmless program", () => {
    expect(classifyCommand("git push origin HEAD", ctx).risky).toBe(false);
    expect(classifyCommand("git push --exec=git-receive-pack origin HEAD", ctx).risky).toBe(false);
  });
});
