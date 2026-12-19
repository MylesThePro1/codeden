import type { AutonomyLevel, ItemOf } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { AcpToolState } from "../src/acp/items";
import { AcpPolicy } from "../src/acp/policy";
import { OpenCodePolicy, type PermissionCall } from "../src/opencode/policy";
import { readOnlyApproval, readOnlyAsk, remembersApproval } from "../src/policy/read-only-ask";
import type { RiskContext } from "../src/policy/risk";

/**
 * A read-only session asks about the reads Auto asks about (a login file, an SSH key, `.env`)
 * instead of letting the read-only allowlist run them unasked, and its approvals offer no
 * session-wide grant (`policy/read-only-ask.ts`).
 */

const ctx: RiskContext = {
  cwd: "/home/me/projects/app",
  extraRoots: [],
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeden",
};

const acpRun = (command: string): AcpToolState => ({
  toolCallId: "c",
  kind: "execute",
  rawInput: { command },
});
const ocRun = (command: string): PermissionCall => ({
  request: { id: "p", sessionID: "s", action: "shell", resources: [command] },
  toolName: "shell",
  toolInput: { command },
});

type Decide = (command: string) => string;
const sessions: [string, (level: AutonomyLevel, role: boolean) => Decide][] = [
  ["ACP", (level, role) => (c) => new AcpPolicy(level, ctx, role).decide(acpRun(c)).kind],
  ["OpenCode", (level, role) => (c) => new OpenCodePolicy(level, ctx, role).decide(ocRun(c)).kind],
];
/** A read-only session: the `read_only` level, or a read-only role at any level. */
const READ_ONLY: [string, AutonomyLevel, boolean][] = [
  ["read_only level", "read_only", false],
  ["read-only role", "auto", true],
  ["read-only role at full", "full", true],
];

const SENSITIVE = [
  "cat .env",
  "cat /home/me/projects/app/.env.local",
  "cat ~/.ssh/id_rsa",
  "cat ~/.config/gh/hosts.yml",
  "head ~/.config/gh/hosts.yml",
  "cat ~/.git-credentials",
  "cat ~/.aws/credentials",
  "cat ~/.codex/auth.json",
  "cat ~/.claude/.credentials.json",
];

describe("an approval asked while read-only offers no session-wide grant", () => {
  const item = {
    id: "approval-1",
    kind: "approval_request",
    status: "in_progress",
    requestId: "1",
    action: "command",
    reason: "r",
    title: "Run `cat .env`",
    options: ["allow_once", "allow_session", "deny"],
  } as ItemOf<"approval_request">;

  it("drops allow_session from a read-only session's options, and keeps them otherwise", () => {
    expect(readOnlyApproval(item, true).options).toEqual(["allow_once", "deny"]);
    expect(readOnlyApproval(item, false)).toBe(item);
  });

  it("remembers an approval only where allow_session was offered and chosen", () => {
    const readOnly = readOnlyApproval(item, true);
    expect(remembersApproval(readOnly, "allow_session")).toBe(false);
    expect(remembersApproval(item, "allow_session")).toBe(true);
    expect(remembersApproval(item, "allow_once")).toBe(false);
  });

  it("a grant never recorded leaves the command asking after the level changes", () => {
    for (const policy of [new AcpPolicy("read_only", ctx), new OpenCodePolicy("read_only", ctx)]) {
      const decide = (c: string) =>
        policy instanceof AcpPolicy ? policy.decide(acpRun(c)).kind : policy.decide(ocRun(c)).kind;
      expect(decide("cat .env")).toBe("ask");
      // The read-only approval offered no allow_session, so nothing was remembered.
      policy.setAutonomy("auto");
      expect(decide("cat .env")).toBe("ask");
    }
  });
});

describe("ACP and OpenCode read-only sessions ask about what Auto asks about", () => {
  for (const [provider, make] of sessions) {
    for (const command of SENSITIVE) {
      it(`${provider}: ${command}`, () => {
        // The reading this rests on: Auto doesn't allow it unasked.
        expect(make("auto", false)(command), `auto: ${command}`).toBe("ask");
        for (const [name, level, role] of READ_ONLY) {
          expect(make(level, role)(command), `${name}: ${command}`).toBe("ask");
        }
      });
    }

    it(`${provider}: a plain read in the worktree still runs`, () => {
      for (const [name, level, role] of READ_ONLY) {
        for (const command of ["ls", "cat README.md", "git status", "gh pr list"]) {
          expect(make(level, role)(command), `${name}: ${command}`).toBe("allow");
        }
      }
    });

    it(`${provider}: a command outside the allowlist is still refused`, () => {
      for (const [name, level, role] of READ_ONLY) {
        expect(make(level, role)("rm -rf src"), name).toBe("deny");
      }
    });

    it(`${provider}: CodeDen's own credentials are still refused`, () => {
      for (const [name, level, role] of READ_ONLY) {
        expect(make(level, role)("cat ~/.codeden/install-token"), name).toBe("deny");
      }
    });
  }

  it("readOnlyAsk asks for every risky verdict and allows none", () => {
    expect(readOnlyAsk({ risky: false })).toBeUndefined();
    expect(readOnlyAsk({ risky: true, action: "secrets", reason: "r" })).toEqual({
      kind: "ask",
      action: "secrets",
      reason: "r",
    });
  });
});
