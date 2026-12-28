import {
  type Session,
  startTimeoutDetail,
  type WorkspaceStarting,
  type WorkspaceStartStep,
} from "@codeden/contracts";
import type { InboxService } from "../inbox-service";
import type { SessionRepo } from "./repo";

/** A start that keeps one step this long made no progress: it explains itself (#5). */
export const START_STALL_MS = 10 * 60_000;

const STEP_TEXT: Record<WorkspaceStartStep, string> = {
  waiting: "waiting for a start slot",
  workspace: "making the workspace",
  setup: "running setup",
  opening: "opening the agent",
};

/** One line for a step, with what the step knows: the command, what it waits behind. */
export function startStepText(starting: Pick<WorkspaceStarting, "step" | "detail">): string {
  const text = STEP_TEXT[starting.step];
  return starting.detail ? `${text} (${starting.detail})` : text;
}

/** Statuses a start step may show on: everything but the ones where no agent is opening. */
const SHOWN: ReadonlySet<Session["status"]> = new Set([
  "created",
  "queued",
  "starting",
  "running",
  "idle",
  "interrupted",
  "failed",
]);

/**
 * Record the step a session's start is on, replacing the previous one (a new `since`), so
 * the UI shows real progress and the stall check measures from the last one.
 */
export function setStartStep(
  repo: SessionRepo,
  sessionId: string,
  step: WorkspaceStartStep,
  detail?: string,
): void {
  const now = new Date().toISOString();
  repo.update(sessionId, (s) => {
    if (!SHOWN.has(s.status) || s.archivedAt) return s;
    const starting: WorkspaceStarting = { step, since: now, ...(detail ? { detail } : {}) };
    return { ...s, workspace: { ...s.workspace, starting } };
  });
}

/** The start finished (or failed): nothing is opening any more. */
export function clearStartStep(repo: SessionRepo, sessionId: string): void {
  repo.update(sessionId, (s) =>
    s.workspace?.starting ? { ...s, workspace: { ...s.workspace, starting: undefined } } : s,
  );
}

export interface StalledStartDeps {
  repo: SessionRepo;
  inbox: Pick<InboxService, "raiseRunFailed">;
  now?: () => number;
  log?: (message: string) => void;
  /** Ends whatever the stalled start still runs (the launcher's attempt), before it is marked. */
  cancel?: (sessionId: string) => void;
  /** Whether a launcher start attempt owns this session right now (it may wait for a slot). */
  live?: (sessionId: string) => boolean;
}

/**
 * Starts that made no progress for `START_STALL_MS` on a real step (workspace, setup, opening)
 * are marked stalled, failed, and raised with an explanation in a `run_failed` item whose Retry
 * continues the same session: the start may still finish (its events then bring the session
 * back), and Retry never opens a second one (the runner refuses a session it already hosts or
 * is opening). A live start waiting for a free start slot is never stalled: queue time does
 * not count. A stale waiting marker with no live attempt (left by a restart) still fails.
 */
export function sweepStalledStarts(deps: StalledStartDeps): string[] {
  const now = (deps.now ?? Date.now)();
  const stalled: string[] = [];
  for (const session of deps.repo.starting()) {
    const starting = session.workspace?.starting;
    if (!starting || starting.stalled || session.archivedAt) continue;
    // Waiting for a start slot has no deadline while its start is alive (#633).
    if (starting.step === "waiting" && deps.live?.(session.id)) continue;
    if (now - Date.parse(starting.since) < START_STALL_MS) continue;
    const detail = startTimeoutDetail({
      step: starting.step,
      elapsedMs: now - Date.parse(starting.since),
      budgetMs: START_STALL_MS,
      attempt: 1,
      maxAttempts: 1,
    });
    // End the attempt first: a start that hangs in an unbounded await must not keep its
    // slot (and the whole queue) after it was reported stalled.
    deps.cancel?.(session.id);
    const message =
      `Starting this session made no progress for ${START_STALL_MS / 60_000} minutes ` +
      `(${startStepText(starting)}; ${detail}; retry when it is free). ` +
      "The machine may be overloaded or the agent stuck. " +
      "Retry when it is free: it continues this same session.";
    const updated = deps.repo.update(session.id, (s) => ({
      ...s,
      status: s.status === "starting" || s.status === "queued" ? "failed" : s.status,
      workspace: s.workspace?.starting
        ? { ...s.workspace, starting: { ...s.workspace.starting, stalled: true } }
        : s.workspace,
    }));
    deps.inbox.raiseRunFailed(updated, "start", message);
    deps.log?.(`session ${session.id}: ${message}`);
    stalled.push(session.id);
  }
  return stalled;
}
