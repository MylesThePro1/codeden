import { describe, expect, it } from "vitest";
import type { ToolAnnotations } from "../src/mcp/define";
import { describeTool } from "../src/mcp/registry";
import { allTools } from "../src/mcp/tools";

/**
 * Every CodeDen tool a PM or the orchestrator sees, what it really does, and the MCP hints that
 * must say so. The hints are only hints, for clients such as Cursor's `ask` mode: what a role may
 * call is decided by its token's role and the provider policy, never by this table.
 */

/** Nothing changes: no writes, messages or started work. */
const R = (openWorld = false): ToolAnnotations => ({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: openWorld,
});

/** Something changes; say what repeats (idempotent) and which world it reaches (openWorld). */
const W = (
  hints: { destructive?: boolean; idempotent?: boolean; openWorld?: boolean } = {},
): ToolAnnotations => ({
  readOnlyHint: false,
  destructiveHint: hints.destructive ?? false,
  idempotentHint: hints.idempotent ?? false,
  openWorldHint: hints.openWorld ?? false,
});

const AUDIT: Record<string, { does: string; hints: ToolAnnotations }> = {
  // Shared tools a PM or the orchestrator can call.
  ask_user: { does: "asks the user and waits for the answer", hints: W({ openWorld: true }) },
  share_to_chat: { does: "shows a file or image in the chat as an artifact", hints: W() },
  generate_image: {
    does: "generates images with the image engine and saves them",
    hints: W({ openWorld: true }),
  },
  read_group_memory: { does: "reads the group's shared memory", hints: R() },
  recall_memory: {
    does: "looks up the project's approved (durable) memory entries",
    hints: R(),
  },
  update_group_memory: {
    does: "stages a new entry in the group's shared memory",
    hints: W(),
  },

  // The orchestrator's tools.
  get_overview: { does: "reads every project's current state", hints: R() },
  list_projects: { does: "reads the project list", hints: R() },
  create_project: {
    does: "adds a project folder or clones a repository",
    hints: W({ openWorld: true }),
  },
  update_project: { does: "changes a project's settings", hints: W({ idempotent: true }) },
  message_pm: {
    does: "sends a message to a PM, which may start its work",
    hints: W({ openWorld: true }),
  },
  ask_pm: {
    does: "asks a PM and waits for its answer, which may start its work",
    hints: W({ openWorld: true }),
  },
  list_inbox: { does: "reads the open inbox items", hints: R() },

  // The PM's tools.
  get_project_status: { does: "reads the project's status digest", hints: R() },
  list_sessions: { does: "reads the project's agent sessions", hints: R() },
  get_session: { does: "reads one agent session in detail", hints: R() },
  start_session: {
    does: "starts an agent session and its worktree",
    hints: W({ openWorld: true }),
  },
  message_session: {
    does: "sends a message to an agent session",
    hints: W({ openWorld: true }),
  },
  stop_session: {
    does: "stops an agent session",
    hints: W({ destructive: true, idempotent: true, openWorld: true }),
  },
  answer_question: {
    does: "answers an agent's question, which carries on with it",
    hints: W({ idempotent: true, openWorld: true }),
  },
  list_inbox_items: { does: "reads the project's open inbox items", hints: R() },
  resolve_inbox_item: {
    does: "settles a stale inbox item (the user can restore it)",
    hints: W({ idempotent: true }),
  },
  list_scheduled_runs: { does: "reads the upcoming automation runs", hints: R() },
  skip_next_run: {
    does: "skips an automation's next run",
    hints: W({ destructive: true }),
  },
  pause_automation: { does: "pauses an automation", hints: W({ idempotent: true }) },
  resume_automation: { does: "resumes a paused automation", hints: W({ idempotent: true }) },
  cancel_queued_run: {
    does: "cancels a queued automation run",
    hints: W({ destructive: true, idempotent: true }),
  },
  message_orchestrator: {
    does: "sends a message to the orchestrator",
    hints: W({ openWorld: true }),
  },
  read_project_notes: { does: "reads the project's notes", hints: R() },
  update_project_notes: {
    does: "appends to or replaces the project's notes",
    hints: W({ destructive: true }),
  },
  list_issues: { does: "reads the project's GitHub issues", hints: R(true) },
  get_issue: { does: "reads one GitHub issue and its comments", hints: R(true) },
  triage_issue: {
    does: "labels, comments on and may close a GitHub issue",
    hints: W({ destructive: true, openWorld: true }),
  },
  create_issue: { does: "creates a GitHub issue", hints: W({ openWorld: true }) },
  list_automations: { does: "reads the project's automations", hints: R() },
  run_automation: {
    does: "runs an automation now, starting its work",
    hints: W({ openWorld: true }),
  },
  create_automation: { does: "creates an automation, switched off", hints: W() },
  update_automation: { does: "changes an automation", hints: W({ idempotent: true }) },
  report_triage: {
    does: "records a triage decision, which may start work or ask the user",
    hints: W({ openWorld: true }),
  },

  // Wake-ups, for the orchestrator and PMs.
  schedule_wakeup: { does: "schedules a wake-up for this session", hints: W() },
  list_wakeups: { does: "reads this session's pending wake-ups", hints: R() },
  cancel_wakeup: {
    does: "cancels a pending wake-up",
    hints: W({ destructive: true, idempotent: true }),
  },

  // GitHub tools a PM shares with agents.
  comment_on_issue: {
    does: "posts a comment on a GitHub issue or pull request",
    hints: W({ openWorld: true }),
  },
  get_pr_status: { does: "reads a pull request's live status from GitHub", hints: R(true) },

  // Workspace tools a PM shares with agents.
  repo_map: {
    does: "reads a bounded map of a workspace subtree's source files and symbols",
    hints: R(),
  },

  // The factory's PM tools.
  factory_status: { does: "reads the factory loop, its items and merge checks", hints: R(true) },
  factory_admit_issue: {
    does: "admits an untrusted issue into the factory",
    hints: W({ openWorld: true }),
  },
  factory_set_type: {
    does: "moves a waiting item to another pipeline",
    hints: W({ idempotent: true }),
  },
  factory_allow_large_change: {
    does: "lets an oversized item go ahead",
    hints: W({ idempotent: true }),
  },
  factory_retry_item: {
    does: "runs a stopped factory item again",
    hints: W({ openWorld: true }),
  },
  factory_record_decision: {
    does: "records a decision in the user's inbox (once per question)",
    hints: W({ idempotent: true }),
  },
  factory_hold_issue: {
    does: "holds an issue out of the factory loop (label and reason)",
    hints: W({ idempotent: true, openWorld: true }),
  },
  factory_release_issue: {
    does: "releases a held issue back into the factory loop",
    hints: W({ idempotent: true, openWorld: true }),
  },

  // Setting a factory up.
  factory_guide: { does: "reads how factories work", hints: R() },
  factory_setup_status: { does: "reads how far a project's factory setup is", hints: R(true) },
  create_app_project: { does: "makes a new app folder with git in it", hints: W() },
  read_vision: { does: "reads the project's vision file", hints: R() },
  write_vision: {
    does: "replaces the project's vision file",
    hints: W({ destructive: true, idempotent: true }),
  },
  commit_project: { does: "makes the project's first commit", hints: W() },
  create_github_repository: {
    does: "creates a GitHub repository and pushes to it, once the user agrees",
    hints: W({ openWorld: true }),
  },
  set_autonomy_mode: {
    does: "changes the project's mode, auto-merge or budget, which may start work",
    hints: W({ idempotent: true, openWorld: true }),
  },
};

const seenBy = (role: "pm" | "orchestrator") => allTools.filter((t) => t.roles.includes(role));

describe("MCP tool annotations", () => {
  it("audits every tool a PM or the orchestrator sees, and no other", () => {
    const names = [...new Set([...seenBy("pm"), ...seenBy("orchestrator")].map((t) => t.name))];
    expect(names.sort()).toEqual(Object.keys(AUDIT).sort());
  });

  for (const [name, { does, hints }] of Object.entries(AUDIT)) {
    it(`${name}: ${does}`, () => {
      const tool = allTools.find((t) => t.name === name);
      if (!tool) throw new Error(`${name} is in the registry`);
      // Through the listing, so a declaration dropped on the way to the client fails too.
      expect(describeTool(tool).annotations, does).toEqual(hints);
    });
  }

  it("lists claim_paths only to agents, with honest mutation hints", () => {
    const tool = allTools.find((t) => t.name === "claim_paths");
    expect(tool).toBeDefined();
    if (!tool) throw new Error("claim_paths is registered");
    expect(tool.roles).toEqual(["agent"]);
    expect(tool.scope).toBe("project");
    expect(describeTool(tool).annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("declares every hint explicitly, so none falls back on MCP's defaults", () => {
    for (const tool of allTools) {
      if (!tool.annotations) continue;
      expect(Object.keys(tool.annotations).sort(), tool.name).toEqual([
        "destructiveHint",
        "idempotentHint",
        "openWorldHint",
        "readOnlyHint",
      ]);
    }
  });
});
