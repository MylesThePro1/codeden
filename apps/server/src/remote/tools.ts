import {
  type ApprovalDecision,
  type InboxItem,
  InboxItemKind,
  type ItemOf,
  type RemoteAgentAction,
  type RemoteAgentScope,
  type RemoteAgentToken,
  SessionStatus,
} from "@codeden/contracts";
import { z } from "zod";
import { ToolError } from "../mcp/define";
import { compactSession, projectFor, trackedProject } from "../mcp/tools/shared/helpers";
import {
  approvalItem,
  lastAssistantMessage,
  questionItem,
} from "../mcp/tools/shared/session-items";
import type { AppServices } from "../services/container";
import { renderProjectDigest } from "../services/orchestration/digest";

/** What a remote tool handler gets: the application services and the verified token. */
export interface RemoteToolContext {
  services: AppServices;
  /** The token's public record (its label is the audit actor). */
  token: RemoteAgentToken;
}

/** Who acts, for the audit trail: the token's label, never its secret. */
interface AuditEntry {
  action: RemoteAgentAction;
  inboxItemId?: string | null;
  targetSessionId?: string | null;
  detail?: string | null;
}

/** Append one `remote_agent.action` event: every state-changing remote call is attributed. */
function recordAudit(services: AppServices, token: RemoteAgentToken, entry: AuditEntry): void {
  services.store.append([
    {
      type: "remote_agent.action",
      sessionId: null,
      payload: {
        actor: token.label,
        tokenId: token.id,
        action: entry.action,
        inboxItemId: entry.inboxItemId ?? null,
        targetSessionId: entry.targetSessionId ?? null,
        detail: entry.detail ?? null,
      },
    },
  ]);
}

/** One tool of the remote MCP surface, gated by a scope. */
export interface RemoteTool<I extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  scope: RemoteAgentScope;
  input: I;
  handler: (input: z.output<I>, ctx: RemoteToolContext) => Promise<unknown>;
}

/** Identity helper that infers the input type. */
export function defineRemoteTool<I extends z.ZodType>(tool: RemoteTool<I>): RemoteTool<I> {
  return tool;
}

/** Any remote tool, for lists. */
// biome-ignore lint/suspicious/noExplicitAny: the list holds heterogeneous tools.
export type AnyRemoteTool = RemoteTool<any>;

/** A compact inbox item for an external agent: enough to decide, nothing internal. */
function compactInbox(services: AppServices, item: InboxItem) {
  const asked =
    item.requestId && item.sessionId
      ? questionItem(services.db, item.sessionId, item.requestId)
      : undefined;
  const approval =
    item.requestId && item.sessionId
      ? approvalItem(services.db, item.sessionId, item.requestId)
      : undefined;
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    body: item.body ? item.body.slice(0, 2_000) : null,
    projectId: item.projectId,
    sessionId: item.sessionId,
    requestId: item.requestId,
    issue: item.issue?.number ?? null,
    pr: item.pr?.number ?? null,
    decision: item.decision ?? null,
    priority: item.priority,
    createdAt: item.createdAt,
    // For answering: the questions and their ids/options.
    ...(asked
      ? {
          questions: asked.questions.map((q) => ({
            id: q.id,
            header: q.header ?? null,
            question: q.question,
            options: q.options.map((o) => o.label),
            multiSelect: q.multiSelect,
            allowFreeText: q.allowFreeText,
          })),
        }
      : {}),
    // For approving: what the request is for and the decisions it offers.
    ...(approval
      ? {
          approval: {
            action: approval.action,
            reason: approval.reason ?? null,
            command: approval.command ? approval.command.slice(0, 1_000) : null,
            paths: approval.paths ?? null,
            options: approval.options,
          },
        }
      : {}),
  };
}

/** An open inbox item that can be acted on here, or the reason it can't. */
function actionableItem(
  services: AppServices,
  id: string,
  kind: "approval" | "question",
): InboxItem & { sessionId: string; requestId: string } {
  const item = services.inbox.get(id);
  if (item.status !== "open") throw new ToolError(`That item was already ${item.status}.`);
  if (item.kind !== kind) {
    throw new ToolError(
      `Only ${kind === "approval" ? "approvals" : "questions"} work here (this is a ${item.kind}).`,
    );
  }
  if (!item.sessionId || !item.requestId) {
    throw new ToolError("That item belongs to no agent session.");
  }
  return item as InboxItem & { sessionId: string; requestId: string };
}

/**
 * Why a remote token may not decide `approval`, or null when it may. Scoping narrows the
 * owner's authority and never widens it: approving an access to secrets stays with the owner
 * at the computer, and an approval whose request can no longer be checked is refused rather
 * than approved blind.
 */
export function remoteApprovalRefusal(
  approval: ItemOf<"approval_request"> | undefined,
): string | null {
  if (!approval) {
    return "This approval's request is not in the transcript any more, so it cannot be checked here. Open it in CodeDen on the computer.";
  }
  if (approval.action === "secrets") {
    return "Approving access to secrets stays with the owner at the computer running CodeDen.";
  }
  return null;
}

/** `list_projects`: the projects and their ids. */
export const listProjects = defineRemoteTool({
  name: "list_projects",
  description:
    "List the CodeDen projects on this computer: id, name, kind, GitHub repo and whether it is archived. Use an id with the other tools.",
  scope: "read",
  input: z.object({ includeArchived: z.boolean().optional() }),
  handler: async ({ includeArchived }, { services }) => {
    const projects = services.projects.list().filter((p) => includeArchived || !p.archivedAt);
    return {
      count: projects.length,
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
        github: p.kind === "github" ? `${p.github.owner}/${p.github.repo}` : null,
        archived: p.archivedAt !== null,
      })),
    };
  },
});

/** `get_project_status`: the PM's digest, on demand. */
export const getProjectStatus = defineRemoteTool({
  name: "get_project_status",
  description:
    "Current state of one project: running and queued work, next scheduled automation runs, open inbox items, recent finishes and failures. The same digest CodeDen's project manager gets.",
  scope: "read",
  input: z.object({ projectId: z.string().min(1) }),
  handler: async ({ projectId }, { services }) => {
    projectFor(services, projectId);
    return renderProjectDigest(
      services.orchestration.projectStatus(projectId),
      Date.now(),
      services.orchestration.timezone(),
    );
  },
});

/** `list_sessions`: sessions across projects, newest first. */
export const listSessions = defineRemoteTool({
  name: "list_sessions",
  description:
    "List agent sessions, newest first: work key, purpose, status, progress, result, PR. Filter by project, status or work key. Ended sessions are left out unless includeEnded is true or you filter by status.",
  scope: "read",
  input: z.object({
    projectId: z.string().min(1).optional(),
    status: z.array(SessionStatus).optional(),
    workKey: z.string().min(1).optional(),
    includeEnded: z.boolean().optional(),
    limit: z.int().min(1).max(50).optional(),
  }),
  handler: async (input, { services }) => {
    const ended = new Set(["completed", "failed", "stopped"]);
    const list = services.sessionRepo
      .list({
        projectId: input.projectId,
        role: "agent",
        workKey: input.workKey,
        status: input.status,
      })
      .filter((s) => input.status || input.includeEnded || !ended.has(s.status))
      .slice(0, input.limit ?? 20);
    return { count: list.length, sessions: list.map(compactSession) };
  },
});

/** `get_session`: one session with its last reply and what waits on it. */
export const getSession = defineRemoteTool({
  name: "get_session",
  description:
    "One session in detail: work key, purpose, status, progress, provider, model, branch, PR, result, its latest assistant message and the inbox items waiting on it.",
  scope: "read",
  input: z.object({ sessionId: z.string().min(1) }),
  handler: async ({ sessionId }, { services }) => {
    const found = services.sessionRepo.find(sessionId);
    if (!found) throw new ToolError(`No session ${sessionId}. Call list_sessions for the ids.`);
    const session = found.session;
    return {
      session: compactSession(session),
      lastMessage: lastAssistantMessage(services.db, session)?.slice(0, 4_000) ?? null,
      openInbox: services.inbox
        .list({ sessionId: session.id, status: "open" })
        .map((item) => compactInbox(services, item)),
    };
  },
});

/** `get_pr_status`: a pull request's live state. */
export const getPrStatus = defineRemoteTool({
  name: "get_pr_status",
  description:
    "A pull request's live status from GitHub: state, CI checks (with failing ones), review decision, latest reviews, mergeability and linked issues.",
  scope: "read",
  input: z.object({
    projectId: z.string().min(1),
    number: z.int().positive(),
  }),
  handler: async ({ projectId, number }, { services }) => {
    trackedProject(services, projectId);
    const pr = await services.github.getPrStatus(projectId, number);
    return {
      number: pr.number,
      url: pr.url,
      title: pr.title,
      state: pr.state,
      headBranch: pr.headBranch,
      baseBranch: pr.baseBranch,
      checks: {
        state: pr.checks.state,
        passed: pr.checks.passed,
        failed: pr.checks.failed,
        pending: pr.checks.pending,
        failing: pr.checks.checks
          .filter((c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion))
          .map((c) => ({ name: c.name, conclusion: c.conclusion, url: c.url })),
      },
      reviewDecision: pr.reviewDecision,
      mergeable: pr.mergeable,
      linkedIssues: pr.linkedIssues,
      mergedAt: pr.mergedAt,
    };
  },
});

/** `list_inbox`: everything waiting on the owner, approvals first among the rest. */
export const listInbox = defineRemoteTool({
  name: "list_inbox",
  description:
    "Open inbox items (things waiting on the owner): approvals, questions, PR reviews, failures, messages. Filter by project or kind. Each item's id is what resolve_approval and answer_question take.",
  scope: "read",
  input: z.object({
    projectId: z.string().min(1).optional(),
    kinds: z.array(InboxItemKind).optional(),
    limit: z.int().min(1).max(100).optional(),
  }),
  handler: async ({ projectId, kinds, limit }, { services }) => {
    const wanted = kinds ? new Set<InboxItemKind>(kinds) : undefined;
    const items = services.inbox
      .list({ status: "open", projectId })
      .filter((i) => !wanted || wanted.has(i.kind))
      .slice(0, limit ?? 50);
    return { count: items.length, items: items.map((item) => compactInbox(services, item)) };
  },
});

/** `resolve_approval` (control): approve or reject one pending approval. */
export const resolveApproval = defineRemoteTool({
  name: "resolve_approval",
  description:
    "Approve or reject one pending approval from the inbox, by its item id. decision is allow_once, allow_session or deny; note is passed to the agent. Refused for approvals that are no longer open, belong to no session, or ask for access to secrets (those stay with the owner).",
  scope: "control",
  input: z.object({
    inboxItemId: z.string().min(1),
    decision: z.enum(["allow_once", "allow_session", "deny"]),
    note: z.string().max(2_000).optional(),
  }),
  handler: async ({ inboxItemId, decision, note }, { services, token }) => {
    const item = actionableItem(services, inboxItemId, "approval");
    const approval = approvalItem(services.db, item.sessionId, item.requestId);
    const refusal = remoteApprovalRefusal(approval);
    if (refusal) throw new ToolError(refusal);
    const options = approval?.options ?? ["allow_once", "allow_session", "deny"];
    if (!options.includes(decision as ApprovalDecision)) {
      throw new ToolError(`This approval allows only: ${options.join(", ")}.`);
    }
    await services.inbox.resolve(item.id, {
      status: "resolved",
      response: {
        kind: "approval",
        decision: decision as ApprovalDecision,
        ...(note ? { message: note } : {}),
        decidedBy: "remote",
        actor: token.label,
      },
    });
    recordAudit(services, token, {
      action: decision === "deny" ? "reject" : "approve",
      inboxItemId: item.id,
      targetSessionId: item.sessionId,
      detail: decision,
    });
    return `${decision === "deny" ? "Rejected" : "Approved"} (${decision}); the agent was told.`;
  },
});

/** `answer_question` (control): answer one pending question. */
export const answerQuestion = defineRemoteTool({
  name: "answer_question",
  description:
    "Answer one pending question from the inbox, by its item id. answers maps each question id the item shows to the chosen option labels and/or free text. The agent gets the answer at once, or as its next message.",
  scope: "control",
  input: z.object({
    inboxItemId: z.string().min(1),
    answers: z.record(z.string(), z.array(z.string().min(1)).min(1)),
  }),
  handler: async ({ inboxItemId, answers }, { services, token }) => {
    const item = actionableItem(services, inboxItemId, "question");
    const asked = questionItem(services.db, item.sessionId, item.requestId);
    if (!asked) {
      throw new ToolError(
        "That question is not in the transcript any more, so it cannot be answered here.",
      );
    }
    const ids = new Set(asked.questions.map((q) => q.id));
    if (asked.mcpServer) {
      throw new ToolError(
        `This is a form from the ${asked.mcpServer} MCP server: its answers go to that server as data, so it stays with the owner at the computer.`,
      );
    }
    const unknown = Object.keys(answers).filter((id) => !ids.has(id));
    if (unknown.length > 0) {
      throw new ToolError(
        `Unknown question id(s): ${unknown.join(", ")}. This item asks: ${[...ids].join(", ")}.`,
      );
    }
    await services.inbox.resolve(item.id, {
      status: "resolved",
      response: { kind: "answer", answers, actor: token.label },
    });
    recordAudit(services, token, {
      action: "answer",
      inboxItemId: item.id,
      targetSessionId: item.sessionId,
      detail: "answered",
    });
    return "Answered; the agent was told.";
  },
});

/** `send_session_message` (control): follow up with a session. */
export const sendSessionMessage = defineRemoteTool({
  name: "send_session_message",
  description:
    "Send a message to one session (follow-up, correction, answer). It is queued while the session is busy unless whenBusy is steer (inject into the running turn) or reject. The message is recorded as the owner's.",
  scope: "control",
  input: z.object({
    sessionId: z.string().min(1),
    text: z.string().min(1).max(50_000),
    whenBusy: z.enum(["queue", "steer", "reject"]).optional(),
  }),
  handler: async ({ sessionId, text, whenBusy }, { services, token }) => {
    const found = services.sessionRepo.find(sessionId);
    if (!found) throw new ToolError(`No session ${sessionId}. Call list_sessions for the ids.`);
    const result = await services.sessions.send(
      sessionId,
      { input: { text, attachments: [] }, whenBusy: whenBusy ?? "queue" },
      "user",
    );
    recordAudit(services, token, {
      action: "message",
      targetSessionId: sessionId,
      detail: result.status,
    });
    return `Message ${result.status}.`;
  },
});

/** Every remote tool, in listing order: reads first, then the controls. */
export const REMOTE_TOOLS: readonly AnyRemoteTool[] = [
  listProjects,
  getProjectStatus,
  listSessions,
  getSession,
  getPrStatus,
  listInbox,
  resolveApproval,
  answerQuestion,
  sendSessionMessage,
];
