import type { RunnerEvent, SessionStatus } from "@codeden/contracts";
import { isFactorySession } from "../../services/factory/starter";
import { Draft } from "./draft";
import { closeInbox, isRequestItem, openRunFailed, runFailedAgain, runFailedInbox } from "./items";
import { isFactorySigninFailure, signinFailed } from "./signin";
import type { Mutation, ProjectionReader } from "./types";

type ProcessEvent = Extract<RunnerEvent, { kind: "session.process" }>;

const FINAL: ReadonlySet<SessionStatus> = new Set(["completed", "stopped", "failed"]);

/**
 * Provider process lifecycle (runner `session.process` events) -> projection changes. A crash
 * fails the session and raises a `run_failed` inbox item (or updates the session's open one: one
 * item per run); a normal exit stops it; an exit
 * because the runner is going away keeps it resumable (`interrupted` if a turn was cut off). Either way,
 * open questions and approvals can no longer be answered and are dismissed. Pure.
 */
export function reduceProcessEvent(
  reader: ProjectionReader,
  event: ProcessEvent,
  runnerSeq: number,
  ts: string,
): Mutation[] {
  if (event.state !== "crashed" && event.state !== "exited") return [];
  const d = new Draft(reader);
  const record = d.getSession(event.sessionId);
  if (!record) return [];
  const { session } = record;

  for (const inbox of d.openInboxForSession(session.id)) {
    if (inbox.kind !== "approval" && inbox.kind !== "question") continue;
    d.putInbox(closeInbox(inbox, "dismissed", { status: "cancelled", reason: event.state }, ts));
  }
  // Cancel the mirrored items too (#29): dismissing only the inbox item left a live-looking
  // approval card in the transcript that nothing could answer. Deferred `ask_user`
  // questions keep their item, as recovery keeps them (§4.2).
  for (const record of d.openRequestItems(session.id)) {
    if (!isRequestItem(record.item)) continue;
    if (record.item.kind === "user_question" && record.item.deferred) continue;
    d.putItem({ ...record, item: { ...record.item, status: "cancelled" }, updatedAt: ts });
  }

  if (event.state === "exited" && event.reason === "rewound") {
    // In-place rewind: the CodeDen session keeps its status and transcript; its stored resume
    // token already names the rewound copy, which the next send resumes.
    return d.mutations();
  }

  if (event.state === "exited" && event.reason === "runner_exit") {
    // The runner is draining or shutting down: the session stays resumable (§4.2). A turn
    // that was cut off is marked interrupted so recovery continues it after the restart.
    const cutOff =
      event.interruptedTurn || session.status === "running" || session.status === "waiting";
    if (cutOff && !FINAL.has(session.status) && session.status !== "interrupted") {
      d.putSession({ ...session, status: "interrupted", updatedAt: ts }, record.usage);
    }
    return d.mutations();
  }

  if (event.state === "crashed") {
    // The provider refused to open the session: kept with it, so the factory can tell a CLI too
    // old to run (`kind: "setup"`) or signed out from a session that died.
    const refused = event.error?.code === "open_failed" ? event.error : undefined;
    // A sign-in problem is the user's to fix, not the end of the session: one item says what to
    // run, and the session stays resumable so the next message tries the open again. A factory
    // session still fails: the factory moves its work elsewhere.
    if (refused?.kind === "auth" && !isFactorySession(session)) {
      d.putSession(
        {
          ...session,
          status: FINAL.has(session.status) ? session.status : "idle",
          startError: refused,
          updatedAt: ts,
        },
        record.usage,
      );
      signinFailed(d, session, refused.message, ts);
      return d.mutations();
    }
    if (!FINAL.has(session.status) || refused) {
      d.putSession(
        {
          ...session,
          status: FINAL.has(session.status) ? session.status : "failed",
          ...(refused ? { startError: refused } : {}),
          updatedAt: ts,
        },
        record.usage,
      );
    }
    const message = event.error?.message ?? "The agent process crashed";
    // One item per run: a session that fails again (a Retry refused at open) updates its open one.
    const open = openRunFailed(d.openInboxForSession(session.id));
    // A factory session refused as signed out: the user gets the provider's one item instead.
    if (isFactorySigninFailure(session, event.error)) signinFailed(d, session, message, ts);
    else if (open) d.putInbox(runFailedAgain(open, message, ts));
    else {
      const id = `inbox:${session.id}:process:${runnerSeq}`;
      d.putInbox(runFailedInbox(session, id, message, session.rootThreadId, ts));
    }
  } else if (!FINAL.has(session.status)) {
    d.putSession(
      { ...session, status: "stopped", endedAt: session.endedAt ?? ts, updatedAt: ts },
      record.usage,
    );
  }
  return d.mutations();
}
