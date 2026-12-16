import { randomUUID } from "node:crypto";
import {
  agentEventToNewEvent,
  type ProviderInfo,
  type RewindSessionRequest,
  type RewindSessionResponse,
  type Session,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { badRequest, conflict, notFound, type ServiceError } from "../errors";
import type { ProjectService } from "../projects/project-service";
import { type RunnerPort, runnerErrorCode, toServiceError } from "../runner-port";
import { startCompaction } from "./compact";
import { forkPointMissing } from "./fork-turn";
import type { SessionLauncher } from "./launcher";
import { applyPendingConfig } from "./reconfigure";
import type { SessionRepo } from "./repo";
import { sessionWorkdir } from "./workdir";

const BUSY = new Set(["running", "waiting"]);
const NOT_STARTED = new Set(["created", "queued", "starting"]);
/** Writing a checkpoint stages the whole worktree; a big one can take a while. */
const SETTLE_TIMEOUT_MS = 120_000;
/** A provider may start a process to fork (Codex's app-server). */
const FORK_TIMEOUT_MS = 60_000;

/**
 * In-place rewind (`POST /api/sessions/:id/rewind`): the same CodeDen session continues from
 * the end of an earlier turn. Code-only restores that turn's checkpoint in place (every
 * message stays). Conversation (and both) swap the provider conversation for a copy ending
 * with that turn — the existing `provider.fork` machinery with `upTo` — stored as the
 * session's resume token, so the next send resumes the copy; the files keep what later turns
 * made, and later turns stay in the transcript, event log and ledger behind a `rewound`
 * notice. A `summarizeFocus` then compacts the (possibly rewound) conversation, focused
 * where the provider accepts a focus and labelled whole-conversation where it doesn't.
 * Providers without `capabilities.rewind` are refused with the reason, never simulated.
 */

/** What else is under way for the session: a turn on its way, messages waiting, checks. */
export interface RewindBusy {
  /** A turn (or another rewind/compaction) is on its way to the runner. */
  delivering: boolean;
  /** Messages waiting in the session's queue. */
  queued: number;
  /** The project's checks are running after the last turn (§9). */
  checking?: boolean;
}

/**
 * Why the session can't be rewound now, as the error to answer with, or null when it can. The
 * provider is the one the session's runner loaded; unknown (runner away) counts as unable to
 * rewind a conversation, as for compaction.
 */
export function rewindRefusal(
  session: Session,
  provider: ProviderInfo | undefined,
  req: RewindSessionRequest,
  busy: RewindBusy,
): ServiceError | null {
  if (session.archivedAt) {
    return conflict("Archived sessions can't be rewound. Unarchive it first.", "archived");
  }
  if (NOT_STARTED.has(session.status)) {
    return conflict(
      "The session hasn't started yet, so there is nothing to rewind to.",
      "not_started",
    );
  }
  if (req.scope !== "code") {
    if (!session.resumeToken) {
      return conflict("The session has no conversation to rewind yet.", "not_started");
    }
    if (!provider?.capabilities.rewind) {
      const name = provider?.displayName ?? session.provider;
      return conflict(
        `${name} can't rewind a conversation: it can't copy its conversation through an earlier turn.`,
        "unsupported",
      );
    }
  }
  if (req.summarizeFocus && !provider?.capabilities.compact) {
    const name = provider?.displayName ?? session.provider;
    return conflict(
      `${name} can't compact a conversation, so a guided summary can't run.`,
      "unsupported",
    );
  }
  if (BUSY.has(session.status) || busy.delivering) {
    return conflict("A turn is running: rewind once it ends.", "turn_running");
  }
  if (busy.checking) {
    return conflict("The project's checks are running: rewind once they finish.", "checks_running");
  }
  if (busy.queued > 0) {
    return conflict("Messages are waiting to be sent: rewind once they have run.", "turn_running");
  }
  return null;
}

/** Where a rewind to `turnId` lands: through its end, like "Fork from here" (§9). */
export interface RewindAt {
  turnId: string;
  /** The session's turn number of `turnId` (1 is its first). */
  turnNumber: number;
  /** The latest root turn: the conversation already ends there, so nothing is copied. */
  latest: boolean;
  /** Copy only through this fork point (earlier turns, conversation scopes). */
  upTo?: string;
  /** The turn's checkpoint in the projection (earlier turns, code scopes). */
  checkpoint?: number;
}

/**
 * Check that `session` can be rewound to `req.turnId`, before asking the runner anything: a
 * finished turn of its own root thread, with a fork point when the conversation turns back
 * and a checkpoint when the code does (unless it is the latest turn). Throws `ServiceError`s.
 */
export function rewindTurn(
  repo: SessionRepo,
  session: Session,
  req: RewindSessionRequest,
): RewindAt {
  const turn = repo.turn(session.id, req.turnId);
  if (!turn) throw notFound("The session has no such turn", "turn_not_found");
  if (turn.threadId !== session.rootThreadId) {
    throw badRequest("Only the session's own turns can be rewound to", "rewind_unsupported");
  }
  if (turn.status === "running") {
    throw conflict("Wait for the turn to finish before rewinding to it", "turn_running");
  }
  const rootTurns = repo.rootTurnIds(session);
  const turnNumber = rootTurns.indexOf(req.turnId) + 1;
  if (rootTurns.at(-1) === req.turnId) return { turnId: req.turnId, turnNumber, latest: true };
  if (req.scope !== "code" && !turn.forkPoint) {
    throw conflict(
      "This turn can't be rewound to: the provider didn't record where its conversation ended",
      "fork_point_unavailable",
    );
  }
  if (req.scope === "conversation")
    return { turnId: req.turnId, turnNumber, latest: false, upTo: turn.forkPoint as string };
  const checkpoint = repo.turnCheckpoint(session.id, req.turnId);
  if (checkpoint === null) {
    throw conflict("CodeDen has no snapshot of the code at the end of this turn", "no_checkpoint");
  }
  return {
    turnId: req.turnId,
    turnNumber,
    latest: false,
    ...(req.scope === "both" ? { upTo: turn.forkPoint as string } : {}),
    checkpoint,
  };
}

/** The transcript notice a rewind leaves in the turn it landed on (`code: "rewound"`). */
export function rewindNotice(
  at: RewindAt,
  req: RewindSessionRequest,
  summarizeMode: RewindSessionResponse["summarizeMode"],
  providerName: string,
): { message: string; data: Record<string, string | number> } {
  const where = `the end of turn ${at.turnNumber}`;
  const base =
    req.scope === "code"
      ? `Code rewound to how it was after ${where}. Every message stays.`
      : req.scope === "conversation"
        ? `Conversation rewound to ${where}. The files are unchanged, the next message continues from there, and the later turns stay in this transcript.`
        : `Code and conversation rewound to ${where}. The next message continues from there, and the later turns stay in this transcript.`;
  const suffix =
    summarizeMode === "focused" && req.summarizeFocus
      ? ` A guided summary keeping ${req.summarizeFocus} follows.`
      : summarizeMode === "whole"
        ? ` The whole conversation is summarized instead: ${providerName} can't focus a compaction.`
        : "";
  return {
    message: `${base}${suffix}`,
    data: {
      turnId: req.turnId,
      turnNumber: at.turnNumber,
      scope: req.scope,
      summarizeMode,
      ...(req.summarizeFocus ? { summarizeFocus: req.summarizeFocus } : {}),
    },
  };
}

export interface RewindContext {
  repo: SessionRepo;
  store: EventStore;
  projects: Pick<ProjectService, "get">;
  launcher: Pick<SessionLauncher, "resume">;
  /** The runner hosting the session now (a resume may move it). */
  runnerOf: (sessionId: string) => RunnerPort;
  provider: ProviderInfo | undefined;
}

/**
 * The rewind itself (§9): confirm the checkpoint with the runner, copy the conversation
 * through the turn, restore the code, close the hosted provider session (so the next send
 * resumes the copy, never the old conversation), swap the stored resume token to the copy,
 * mark the divider, and start a guided compaction when one was asked for. Until the swap,
 * nothing about the session changes; a copy made but not swapped in is simply left behind,
 * as a fork that loses its race leaves one.
 */
export async function performRewind(
  ctx: RewindContext,
  session: Session,
  req: RewindSessionRequest,
): Promise<RewindSessionResponse> {
  const { repo, runnerOf } = ctx;
  const at = rewindTurn(repo, session, req);
  const needsCode = req.scope !== "conversation";
  const needsConversation = req.scope !== "code";
  const runner = runnerOf(session.id);
  // Only a code rewind needs the worktree to be there; a conversation rewind survives its
  // cleanup having removed it (the next send recreates it).
  const workdir = () => sessionWorkdir(session);

  let checkpointIndex: number | null = null;
  if (needsCode) {
    const { checkpoints } = await runner
      .request(
        { name: "checkpoint.list", cwd: workdir(), sessionId: session.id, settled: true },
        SETTLE_TIMEOUT_MS,
      )
      .catch((error: unknown) => {
        throw toServiceError(error);
      });
    const indexes = checkpoints.map((c) => c.index);
    if (at.latest) {
      checkpointIndex = indexes.at(-1) ?? null;
      if (checkpointIndex === null) {
        throw conflict("This session has no checkpoints yet", "no_checkpoints");
      }
    } else {
      if (!indexes.includes(at.checkpoint as number)) {
        throw conflict(
          "CodeDen has no snapshot of the code at the end of this turn",
          "no_checkpoint",
        );
      }
      checkpointIndex = at.checkpoint as number;
    }
  }

  let forkToken: string | null = null;
  if (needsConversation && !at.latest) {
    const { resumeToken } = await runner
      .request(
        {
          name: "provider.fork",
          providerId: session.provider,
          resumeToken: session.resumeToken as string,
          cwd: forkCwd(ctx, session),
          upTo: at.upTo as string,
        },
        FORK_TIMEOUT_MS,
      )
      .catch((error: unknown) => {
        throw forkPointMissing(error) ?? toServiceError(error);
      });
    forkToken = resumeToken;
  }

  if (needsCode) {
    await runner
      .request(
        {
          name: "checkpoint.restoreFiles",
          cwd: workdir(),
          sessionId: session.id,
          index: checkpointIndex as number,
        },
        SETTLE_TIMEOUT_MS,
      )
      .catch((error: unknown) => {
        throw toServiceError(error);
      });
  }

  if (forkToken) {
    // Close the hosted conversation first: a send that found it still hosted would continue
    // the old conversation and never resume the copy. Not hosted is fine (the stored token
    // alone decides). Only then swap the token the next resume uses.
    await runner
      .request({ name: "session.rewind", sessionId: session.id })
      .catch((error: unknown) => {
        if (runnerErrorCode(error) !== "unknown_session") throw toServiceError(error);
      });
    repo.update(session.id, (s) => ({ ...s, resumeToken: forkToken as string }));
  }

  const providerName = ctx.provider?.displayName ?? session.provider;
  const summarizeMode: RewindSessionResponse["summarizeMode"] = !req.summarizeFocus
    ? "none"
    : ctx.provider?.capabilities.compactFocus
      ? "focused"
      : "whole";
  const notice = rewindNotice(at, req, summarizeMode, providerName);
  ctx.store.append([
    agentEventToNewEvent(session.id, {
      type: "item.completed",
      threadId: session.rootThreadId as string,
      turnId: req.turnId,
      item: {
        id: `rewind-${randomUUID()}`,
        kind: "notice",
        status: "completed",
        level: "info",
        code: "rewound",
        message: notice.message,
        data: notice.data,
      },
    }),
  ]);

  if (req.summarizeFocus) {
    const current = repo.get(session.id);
    await applyPendingConfig(repo, runner, current);
    await startCompaction(
      { repo, launcher: ctx.launcher, runnerOf },
      repo.get(session.id),
      summarizeMode === "focused" ? req.summarizeFocus : undefined,
    );
  }

  return { turnId: req.turnId, scope: req.scope, checkpointIndex, summarizeMode };
}

/** A folder the provider can fork from: the project's own, else the session's cwd. */
function forkCwd(ctx: RewindContext, session: Session): string {
  if (session.projectId) {
    try {
      return ctx.projects.get(session.projectId).path;
    } catch {
      // A removed project: fall through to the session's folder.
    }
  }
  return session.worktreePath ?? session.cwd;
}
