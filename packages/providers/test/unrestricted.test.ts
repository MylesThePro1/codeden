import type { AgentEvent, ItemOf } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { AcpToolState } from "../src/acp/items";
import { AcpPolicy } from "../src/acp/policy";
import { ApprovalBroker } from "../src/approvals";
import { ClaudePolicy } from "../src/claude/permissions";
import { policyOutcome } from "../src/codex/approval-context";
import { levelAllows } from "../src/codex/policy";
import { OpenCodePolicy, type PermissionCall } from "../src/opencode/policy";
import { classifyCommand, type RiskContext } from "../src/policy/risk";

/**
 * The Unrestricted level (§11.2): it never asks, subagents included, but it still refuses the
 * guards that would hand an agent CodeDen itself, the user's accounts or secrets. These are the
 * same cases the classifier raises for every provider, so the matrix runs against each policy.
 */

const ctx: RiskContext = {
  cwd: "C:\\Users\\me\\.codeden\\wt\\codeden\\mine",
  platform: "win32",
  home: "C:\\Users\\me",
  codedenHome: "C:\\Users\\me\\.codeden",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  shell: "powershell",
};

// One command per column of the matrix.
const outside = "Set-Content C:\\Users\\me\\scratch\\out.txt hi";
const secret = "Get-Content C:\\Users\\me\\notes\\.env";
const homeToken = "Get-Content C:\\Users\\me\\.codeden\\install-token";
const login = "Get-Content C:\\Users\\me\\.codex\\auth.json";
const allowListPath = `${ctx.cwd}\\.cursor\\cli.json`;
const allowList = `Set-Content ${allowListPath} '{}'`;
const external = "npm publish";
const siblingRead = "Get-Content C:\\Users\\me\\.codeden\\wt\\other\\s1\\notes.txt";

const claude = (level: "full" | "unrestricted", c: RiskContext = ctx) =>
  new ClaudeCallback(level, c);

/** The Claude policy, with the hook's two steps (denial, then gate) in one helper. */
class ClaudeCallback {
  private readonly policy: ClaudePolicy;
  constructor(level: "full" | "unrestricted", c: RiskContext) {
    this.policy = new ClaudePolicy(level, c);
  }
  deny(command: string): string | undefined {
    return this.policy.denial("Bash", { command });
  }
  ask(command: string): boolean {
    return this.policy.gate("Bash", { command }).ask;
  }
  level(level: "full" | "unrestricted"): void {
    this.policy.setAutonomy(level);
  }
}

const shellCall = (command: string, sessionID = "s1"): PermissionCall => ({
  request: { id: `req-${sessionID}`, sessionID, action: "shell", resources: [command] },
  toolName: "bash",
  toolInput: { command },
});

const editCall = (path: string): PermissionCall => ({
  request: { id: "req-edit", sessionID: "s1", action: "edit", resources: [path] },
  toolName: "edit",
  toolInput: { file_path: path },
});

const acpRun = (command: string): AcpToolState => ({
  toolCallId: "c",
  kind: "execute",
  rawInput: { command },
});
const acpEdit = (path: string): AcpToolState => ({
  toolCallId: "e",
  kind: "edit",
  locations: [{ path }],
});

describe("Unrestricted: never asks, still refuses (§11.2)", () => {
  it("Claude: approves what Full asks about, refuses the hard cases", () => {
    const full = claude("full");
    const unrestricted = claude("unrestricted");
    for (const command of [outside, external]) {
      expect(full.ask(command), command).toBe(true);
      expect(unrestricted.ask(command), command).toBe(false);
      expect(unrestricted.deny(command), command).toBeUndefined();
    }
    for (const command of [secret, homeToken, login, allowList]) {
      expect(full.ask(command), command).toBe(true);
      expect(unrestricted.ask(command), command).toBe(false);
      expect(unrestricted.deny(command), command).toMatch(/^Refused even at Unrestricted/);
    }
  });

  it("Claude: sibling-worktree work stays allowed, and is refused for a may-train model", () => {
    expect(claude("unrestricted").deny(siblingRead)).toBeUndefined();
    expect(claude("unrestricted").ask(siblingRead)).toBe(false);
    // The data-policy guard (#10/#94): a may-train session gets no sibling-worktree allowance.
    const mayTrain = { ...ctx, modelMayTrain: true };
    expect(claude("unrestricted", mayTrain).deny(siblingRead)).toMatch(
      /^Refused even at Unrestricted/,
    );
  });

  it("Claude: downgrading to Full asks again immediately", () => {
    const policy = claude("unrestricted");
    expect(policy.ask(outside)).toBe(false);
    policy.level("full");
    expect(policy.ask(outside)).toBe(true);
  });

  it("OpenCode: allows with an audit entry, refuses the hard cases, and a child session inherits", () => {
    const full = new OpenCodePolicy("full", ctx);
    const unrestricted = new OpenCodePolicy("unrestricted", ctx);
    expect(full.decide(shellCall(outside))).toMatchObject({ kind: "ask" });
    expect(unrestricted.decide(shellCall(outside))).toMatchObject({
      kind: "allow",
      autoApproved: { reason: expect.stringContaining("Unrestricted") },
    });
    // A subagent's child session goes through the same policy, so it inherits the level.
    expect(unrestricted.decide(shellCall(outside, "child-session"))).toMatchObject({
      kind: "allow",
      autoApproved: { action: "outside_worktree" },
    });
    expect(unrestricted.decide(shellCall(secret)).kind).toBe("deny");
    expect(unrestricted.decide(shellCall(homeToken)).kind).toBe("deny");
    expect(unrestricted.decide(shellCall(login)).kind).toBe("deny");
    expect(unrestricted.decide(shellCall(external)).kind).toBe("allow");
    expect(unrestricted.decide(editCall(allowListPath)).kind).toBe("deny");
    unrestricted.setAutonomy("full");
    expect(unrestricted.decide(shellCall(outside))).toMatchObject({ kind: "ask" });
  });

  it("ACP: allows what Full asks about, refuses the hard cases", () => {
    const full = new AcpPolicy("full", ctx);
    const unrestricted = new AcpPolicy("unrestricted", ctx);
    expect(full.decide(acpRun(outside))).toMatchObject({ kind: "ask" });
    expect(unrestricted.decide(acpRun(outside))).toMatchObject({
      kind: "allow",
      autoApproved: { reason: expect.stringContaining("Unrestricted") },
    });
    expect(unrestricted.decide(acpRun(external)).kind).toBe("allow");
    expect(unrestricted.decide(acpRun(secret)).kind).toBe("deny");
    expect(unrestricted.decide(acpRun(homeToken)).kind).toBe("deny");
    expect(unrestricted.decide(acpRun(login)).kind).toBe("deny");
    expect(unrestricted.decide(acpEdit(allowListPath)).kind).toBe("deny");
    unrestricted.setAutonomy("full");
    expect(unrestricted.decide(acpRun(outside))).toMatchObject({ kind: "ask" });
  });

  it("Codex: the level's decision logic allows the same set", () => {
    const risk = (command: string) => classifyCommand(command, ctx);
    expect(levelAllows("full", risk(outside))).toBe(false);
    expect(levelAllows("unrestricted", risk(outside))).toBe(true);
    expect(levelAllows("unrestricted", risk(external))).toBe(true);
    expect(levelAllows("unrestricted", risk(secret))).toBe(false);
    expect(levelAllows("unrestricted", risk(homeToken))).toBe(false);
    expect(levelAllows("unrestricted", risk(login))).toBe(false);
    expect(levelAllows("unrestricted", risk(allowList))).toBe(false);
  });

  it("Codex: a subagent thread's auto-approval is recorded as an audit entry in its own thread", () => {
    const events: AgentEvent[] = [];
    const broker = new ApprovalBroker((event) => events.push(event));
    const item = {
      id: "approval-1",
      kind: "approval_request",
      status: "in_progress",
      requestId: "r1",
      action: "command",
      title: "Run a command",
      options: ["allow_once", "deny"],
    } as ItemOf<"approval_request">;
    const ac = {
      broker,
      risk: ctx,
      autonomy: () => "unrestricted" as const,
      ctx: () => ({ threadId: "child-thread", turnId: "child-turn" }),
      filePaths: () => [],
    };
    expect(
      policyOutcome(ac, { threadId: "parent", turnId: "t1" }, item, classifyCommand(outside, ctx)),
    ).toBe("approved");
    expect(events.at(-1)).toMatchObject({
      type: "item.completed",
      threadId: "child-thread",
      turnId: "child-turn",
      item: {
        status: "completed",
        decidedBy: "policy",
        autoApproved: { level: "unrestricted" },
      },
    });
    expect(
      policyOutcome(ac, { threadId: "parent", turnId: "t1" }, item, classifyCommand(secret, ctx)),
    ).toBe("refused");
    expect(events.at(-1)).toMatchObject({
      type: "item.completed",
      item: { status: "declined", decision: "deny", decidedBy: "policy" },
    });
  });
});
