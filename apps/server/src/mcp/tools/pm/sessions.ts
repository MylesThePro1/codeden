import {
  ConflictDecision,
  FACTORY_HOLD_REASON_MAX,
  localWorkUrl,
  messageFrom,
  type Project,
  ProviderId,
  projectBlocksTraining,
  ReasoningEffort,
  SessionStatus,
  StartedBy,
  StartSessionRequest,
  tracksWork,
  WorkKey,
} from "@codeden/contracts";
import { z } from "zod";
import type { AppServices } from "../../../services/container";
import { errorMessage } from "../../../services/errors";
import { modelTrainingOf } from "../../../services/providers/model-data-policy";
import {
  resolveTaskRoute,
  type TaskRouteCandidate,
  type TaskRouteOutcome,
} from "../../../services/providers/task-router";
import { defineTool, ToolError } from "../../define";
import { agentSessionOf, compactSession, compactWork, projectFor } from "../shared/helpers";
import { describeProviderParam, fallbackProvider } from "../shared/provider-choices";
import { assertMayStartOnIssues, issuesNamed } from "./issue-trust";

const ENDED = new Set(["completed", "failed", "stopped"]);

const issueUrl = (project: Project, number: number) =>
  project.kind === "github"
    ? `https://github.com/${project.github.owner}/${project.github.repo}/issues/${number}`
    : localWorkUrl(project.id, number);

async function resolveAutoModel(
  services: AppServices,
  project: Project,
  opts: {
    roleDefault: { provider: string; model: string | null } | null;
    provider?: string;
  },
): Promise<{
  provider: string;
  model: string | null;
  source: "rule" | "measured" | "default";
  reason: string;
  task: string;
} | null> {
  // Kept local to the PM start path; no inference, no network.
  const task = "feature";
  const routing = services.settings.get().providers.taskRouting;
  const candidates: TaskRouteCandidate[] = [];
  for (const info of services.runner.providers()) {
    if (opts.provider && info.id !== opts.provider) continue;
    for (const m of info.models) {
      if (m.id === "default") continue;
      const unavailable = services.factory.modelUnavailable(info.id, m.id);
      const reason = (unavailable?.reason ?? "").toLowerCase();
      const benched = reason.includes("bench");
      candidates.push({
        provider: info.id,
        model: m.id,
        mayTrain: modelTrainingOf(info, m.id) === "may-train",
        benched,
        limited: Boolean(unavailable) && !benched,
        supportsReadOnly: info.capabilities.readOnly === true,
      });
    }
  }

  let outcomes: TaskRouteOutcome[] = [];
  try {
    const sc = await services.factory.scorecard(project.id, 30);
    outcomes = sc.builders.flatMap((r) =>
      r.builder
        ? [
            {
              provider: r.builder.provider,
              model: r.builder.model,
              finished: r.finished,
              merged: r.merged,
              failed: r.failed,
              firstPass: r.firstPass,
              reverted: r.reverted,
            },
          ]
        : [],
    );
  } catch {
    // No scorecard data: resolver falls through to rules/default.
  }

  const result = resolveTaskRoute({
    task,
    settings: routing,
    candidates,
    outcomes,
    roleDefault: opts.roleDefault,
    blocksTraining: projectBlocksTraining(project),
    requireReadOnly: false,
  });
  return result ? { ...result, task } : null;
}

/** `list_sessions` (§8.4, always loaded): the project's agent sessions. */
export const listSessions = defineTool({
  name: "list_sessions",
  description:
    "List this project's agent sessions, newest first, with work key, purpose, status, progress and result. Filter by status, workKey or who started them. Ended sessions (completed, failed, stopped) are left out unless includeEnded is true or you filter by status.",
  roles: ["pm"],
  scope: "project",
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  alwaysLoad: true,
  input: z.object({
    status: z.array(SessionStatus).optional(),
    workKey: z.string().min(1).optional(),
    startedBy: StartedBy.shape.kind.optional(),
    includeEnded: z.boolean().optional(),
    limit: z.int().min(1).max(100).optional(),
  }),
  handler: async (input, { services, projectId }) => {
    const list = services.sessionRepo
      .list({ projectId, role: "agent", workKey: input.workKey, status: input.status })
      .filter((s) => !input.startedBy || s.startedBy.kind === input.startedBy)
      .filter((s) => input.status || input.includeEnded || !ENDED.has(s.status))
      .slice(0, input.limit ?? 20);
    return { count: list.length, sessions: list.map(compactSession) };
  },
});

/** `start_session` (§8.2, §8.4): start an agent session, with the conflict check built in. */
export const startSession = defineTool({
  name: "start_session",
  description:
    "Start an agent session in its own worktree to do one piece of work. Always pass a workKey (issue:<n>, pr:<n>, automation:<name> or request:<slug>) and a one-line purpose; add scope (paths or area) when known. For an issue whose author isn't trusted (not a trusted author, not CodeDen's GitHub account, no write access), it starts only in a turn the user's own message started; otherwise it is refused and you put the issue in the user's inbox with report_triage (decision 'ready'). If matching work is already running or queued, nothing starts and the result is 'conflict' with the existing work: choose the resolution yourself and call again with conflict = {resolution: 'wait'} (queue behind it), {resolution: 'skip'} (it is the same work), {resolution: 'join', sessionId} (send the prompt to the existing session) or {resolution: 'force', reason}.",
  roles: ["pm"],
  scope: "project",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  alwaysLoad: true,
  // The loaded providers and whether each is ready, as of this listing.
  describeInput: describeProviderParam(
    "provider",
    "Leave it out to use the project's default provider when it is ready, else the default provider for agents in Settings when it is ready (when that is auto, the first ready provider in a fixed order); when none of them is ready, the call is refused with this list.",
    "An id that isn't loaded is refused while the runner is connected. A provider you name isn't checked for readiness: on one that isn't ready the session is created and then fails to start or fails its first turn, so pick one that is ready.",
  ),
  input: z.object({
    prompt: z
      .string()
      .min(1)
      .max(50_000)
      .describe(
        "The brief for the agent: goal, context, acceptance criteria, and the decisions you already made (defaults, scope, whether to open a pull request), so the agent doesn't have to ask",
      ),
    purpose: z.string().trim().min(1).max(300),
    workKey: WorkKey.optional(),
    scope: z
      .object({ paths: z.array(z.string()).optional(), area: z.string().optional() })
      .optional(),
    title: z.string().trim().min(1).max(200).optional(),
    issueNumber: z.int().positive().optional(),
    provider: ProviderId.optional(),
    model: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Model id, or "auto" to resolve through task routing (rules/measured/default) without starting inference',
      ),
    effort: ReasoningEffort.optional(),
    largeContext: z
      .boolean()
      .optional()
      .describe(
        "Large-context mode. Leave it off for almost all work: the session then compacts at its role's token cap, which keeps turns fast and focused. Turn it on only when the work genuinely has to hold a very large amount at once that summaries would lose: a whole-repository audit or security sweep, a migration or refactor that must see most of a codebase together, or analysis of huge logs or transcripts. Say why in the purpose.",
      ),
    conflict: ConflictDecision.optional(),
    reportTo: z
      .enum(["orchestrator"])
      .optional()
      .describe(
        "'orchestrator' when the orchestrator passed this work on: its finish or failure also reaches the orchestrator, so it can tell the user",
      ),
  }),
  handler: async (input, { services, projectId, sessionId, caller }) => {
    const project = projectFor(services, projectId);
    await assertMayStartOnIssues(services, { caller, sessionId }, project, issuesNamed(input));
    // `auto` names none, as for the session service. Joining or skipping starts nothing, so it
    // needs no provider.
    const named = input.provider === "auto" ? undefined : input.provider;
    const startsNothing =
      input.conflict?.resolution === "join" || input.conflict?.resolution === "skip";
    let provider = named ?? (startsNothing ? undefined : await fallbackProvider(services, project));
    let model = input.model;
    let modelRoute:
      | {
          task: string;
          source: "rule" | "measured" | "default";
          reason: string;
          provider: string;
          model: string | null;
        }
      | undefined;

    // model:"auto" resolves through the task-routing resolver (no inference/network). The
    // resolved provider/model is recorded on start meta and the reason is returned as a notice.
    if (model === "auto" && !startsNothing) {
      const resolved = await resolveAutoModel(services, project, {
        roleDefault: provider ? { provider, model: null } : null,
        provider: named,
      });
      if (resolved) {
        provider = resolved.provider;
        model = resolved.model ?? undefined;
        modelRoute = {
          task: resolved.task,
          source: resolved.source,
          reason: resolved.reason,
          provider: resolved.provider,
          model: resolved.model,
        };
      } else {
        // No eligible route: fall back to the normal default-provider start (no model pinned).
        model = undefined;
      }
    }

    const issue =
      input.issueNumber && tracksWork(project)
        ? { number: input.issueNumber, url: issueUrl(project, input.issueNumber) }
        : undefined;
    const req = StartSessionRequest.parse({
      projectId,
      role: "agent",
      provider,
      model,
      effort: input.effort,
      largeContext: input.largeContext,
      purpose: input.purpose,
      workKey: input.workKey ?? (input.issueNumber ? `issue:${input.issueNumber}` : undefined),
      scope: input.scope,
      title: input.title,
      issue,
      startedBy: { kind: "pm", id: sessionId ?? undefined, reportTo: input.reportTo },
      parentSessionId: sessionId ?? undefined,
      // The brief is the session's first message: no sender line, but the transcript shows
      // it as the PM's.
      input: { text: input.prompt, from: "pm" },
      conflict: input.conflict,
    });
    const result = await services.sessions.start(req);
    if (modelRoute && "sessionId" in result) {
      services.sessionRepo.setStartMeta(result.sessionId, (meta) => ({
        ...(meta ?? {
          workspaceMode: "worktree" as const,
          workspaceFallback: null,
          forced: null,
          queuedBehind: [],
        }),
        modelRoute,
      }));
      const notice = `Auto (measured): ${modelRoute.reason}`;
      return { ...result, modelRoute, notice };
    }
    switch (result.status) {
      case "started":
        return {
          status: "started",
          sessionId: result.sessionId,
          ...(result.overlap ? { overlap: result.overlap } : {}),
        };
      case "queued":
        return {
          status: "queued",
          sessionId: result.sessionId,
          behind: result.behind,
          ...(result.overlap ? { overlap: result.overlap } : {}),
        };
      case "skipped":
        return { status: "skipped", message: "Nothing was started." };
      case "joined":
        return {
          status: "joined",
          sessionId: result.sessionId,
          message: "Sent to the existing session.",
        };
      case "conflict":
        return {
          status: "conflict",
          message:
            "Matching work is already running or queued; nothing was started. Choose a resolution yourself and call start_session again with it: wait (queue behind it), skip (it is the same work), join with sessionId (it adds to that work) or force with a reason. Then say in one line what you chose.",
          existing: result.existing.map(compactWork),
        };
    }
  },
});

/** `message_session` (§8.2): follow up with one of the project's agents. */
export const messageSession = defineTool({
  name: "message_session",
  description:
    "Send a message to one of this project's agent sessions (follow-up, correction, answer). While it is busy the message interrupts by default (whenBusy 'now'): it joins the running turn, or ends the turn and goes next where the provider cannot take one mid-turn. Use 'queue' only for a separate next task that can wait.",
  roles: ["pm"],
  scope: "project",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  alwaysLoad: true,
  input: z.object({
    sessionId: z.string().min(1),
    text: z.string().min(1).max(50_000),
    whenBusy: z.enum(["now", "queue", "steer"]).optional(),
  }),
  handler: async ({ sessionId, text, whenBusy }, { services, projectId }) => {
    const session = agentSessionOf(services, sessionId, projectId);
    const res = await services.sessions.send(
      session.id,
      {
        input: messageFrom("pm", text),
        whenBusy: whenBusy === "steer" ? "steer" : "queue",
      },
      "pm",
    );
    if (res.status !== "queued" || (whenBusy ?? "now") !== "now") return `Message ${res.status}.`;
    // Only a running turn is interrupted: a session that waits for a slot or a login keeps its queue.
    const busy = ["running", "waiting"].includes(services.sessionRepo.get(session.id).status);
    const queued = services.queue.list(session.id).messages.at(-1);
    if (!busy || !queued) return "Message queued.";
    try {
      return `Message ${(await services.queue.sendNow(session.id, queued.id)).status}.`;
    } catch (error) {
      // Delivered between the two calls, or put back in the queue: the message is not lost.
      const sent = !services.queue.list(session.id).messages.some((m) => m.id === queued.id);
      if (sent) return "Message sent.";
      return `Message queued (${errorMessage(error)}).`;
    }
  },
});

/**
 * `stop_session` (§8.4, always loaded): stop one of the project's agents. A factory builder or
 * reviewer stopped with a reason stops its item as the PM's call, not as a failure (§10.1).
 */
export const stopSession = defineTool({
  name: "stop_session",
  description:
    "Stop one of this project's agent sessions (it can be resumed later). Use it for duplicates, runaway work or work that is no longer wanted; say why in reason. For a factory builder or reviewer, the reason (held, superseded, waiting on another PR) stops its item as your call: it never counts towards the factory's pause after failures in a row, and factory_retry_item runs it again later. Without a reason it counts as a failed item. To keep an issue from being started at all, use factory_hold_issue.",
  roles: ["pm"],
  scope: "project",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  alwaysLoad: true,
  input: z.object({
    sessionId: z.string().min(1),
    reason: z.string().max(FACTORY_HOLD_REASON_MAX).optional(),
  }),
  handler: async ({ sessionId, reason }, { services, projectId }) => {
    const session = agentSessionOf(services, sessionId, projectId);
    if (ENDED.has(session.status))
      throw new ToolError(`Session ${session.id} already ${session.status}`);
    // Recorded before the stop, so the loop never sees the stopped session without it.
    const why = reason?.trim();
    const item = why
      ? services.factory.recordStop(projectId, session.id, { reason: why, by: "pm" })
      : null;
    let stopped: Awaited<ReturnType<typeof services.sessions.stop>>;
    try {
      stopped = await services.sessions.stop(session.id);
    } catch (error) {
      if (item) services.factory.recordStop(projectId, session.id, null);
      throw error;
    }
    return {
      status: stopped.status,
      sessionId: session.id,
      ...(item ? { factoryItemId: item.id } : {}),
    };
  },
});
