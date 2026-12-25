import { randomUUID } from "node:crypto";
import {
  agentEventToNewEvent,
  type ProviderInfo,
  type RewindPreviewResponse,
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
/** How long a latest-turn rewind waits for that turn's checkpoint to be projected. */
const LATEST_CHECKPOINT_WAIT_MS = 10_000;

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
 *
 * The code restore is destructive, so it is railed like a send into a shared checkout: the
 * session service refuses while another active task uses the same folder, here the runner
 * must report nothing running on the session and nothing busy in the worktree (a turn the
 * projection has not seen yet, a terminal, a checked process), changes no checkpoint covers
 * (hand edits after the last turn) refuse as `dirty_tree`, and a safety checkpoint is taken
 * immediately before restoring so a failed restore (a file locked by a dev server, say)
 * rolls the tree back whole instead of leaving it half-restored.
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

/** The transcript notice a rewind leaves (`code: "rewound"`), in the then-latest turn. */
export function rewindNotice(
  at: RewindAt,
  req: RewindSessionRequest,
  summarizeMode: RewindSessionResponse["summarizeMode"],
  providerName: string,
  restored: string[],
  deleted: string[],
): { message: string; data: Record<string, string | number | string[]> } {
  const where = `the end of turn ${at.turnNumber}`;
  const base =
    req.scope === "code"
      ? `Code rewound to how it was after ${where}. Every message stays.`
      : req.scope === "conversation"
        ? `Conversation rewound to ${where}. The files are unchanged, the next message continues from there, and the later turns stay in this transcript.`
        : `Code and conversation rewound to ${where}. The next message continues from there, and the later turns stay in this transcript.`;
  const files =
    req.scope === "conversation"
      ? ""
      : ` Restored ${restored.length} file${restored.length === 1 ? "" : "s"}, deleted ${deleted.length}.`;
  const suffix =
    summarizeMode === "focused" && req.summarizeFocus
      ? ` A guided summary keeping ${req.summarizeFocus} follows.`
      : summarizeMode === "whole"
        ? ` The whole conversation is summarized instead: ${providerName} can't focus a compaction.`
        : "";
  return {
    message: `${base}${files}${suffix}`,
    data: {
      turnId: req.turnId,
      turnNumber: at.turnNumber,
      scope: req.scope,
      summarizeMode,
      restored,
      deleted,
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
  /** Whether the session was told to stop since (`SessionStops.watch`). */
  isStopped: () => boolean;
}

interface SettledCheckpoints {
  indexes: number[];
  latest: number;
}

/**
 * The target turn's own checkpoint index, confirmed with the runner's settled list. The
 * latest turn's checkpoint is waited for in the projection (bounded): restoring the newest
 * settled checkpoint instead could silently fall back to an older turn's snapshot when this
 * turn's checkpoint write failed, so a missing one refuses loudly.
 */
async function targetCheckpoint(
  ctx: RewindContext,
  session: Session,
  at: RewindAt,
  cwd: string,
): Promise<{ index: number; settled: SettledCheckpoints }> {
  const runner = ctx.runnerOf(session.id);
  const { checkpoints } = await runner
    .request(
      { name: "checkpoint.list", cwd, sessionId: session.id, settled: true },
      SETTLE_TIMEOUT_MS,
    )
    .catch((error: unknown) => {
      throw toServiceError(error);
    });
  const indexes = checkpoints.map((c) => c.index);
  let index: number | null;
  if (at.latest) {
    index = await pollTurnCheckpoint(ctx.repo, session.id, at.turnId);
    if (index === null || !indexes.includes(index)) {
      throw conflict(
        "CodeDen has no snapshot of the code at the end of this turn yet (its checkpoint may have failed to write), so the code can't be rewound to it",
        "no_checkpoint",
      );
    }
  } else {
    index = at.checkpoint as number;
    if (!indexes.includes(index)) {
      throw conflict(
        "CodeDen has no snapshot of the code at the end of this turn",
        "no_checkpoint",
      );
    }
  }
  return { index, settled: { indexes, latest: indexes.at(-1) ?? index } };
}

async function pollTurnCheckpoint(
  repo: SessionRepo,
  sessionId: string,
  turnId: string,
): Promise<number | null> {
  const deadline = Date.now() + LATEST_CHECKPOINT_WAIT_MS;
  for (;;) {
    const checkpoint = repo.turnCheckpoint(sessionId, turnId);
    if (checkpoint !== null) return checkpoint;
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Worktree paths that differ from checkpoint `from` (the tree now versus then). */
async function diffPaths(
  runner: RunnerPort,
  cwd: string,
  sessionId: string,
  from: number,
  to?: number,
): Promise<{ path: string; status: string; oldPath?: string }[]> {
  const result = await runner
    .request(
      { name: "checkpoint.diff", cwd, sessionId, from, ...(to !== undefined ? { to } : {}) },
      SETTLE_TIMEOUT_MS,
    )
    .catch((error: unknown) => {
      throw toServiceError(error);
    });
  return result.files;
}

/**
 * Worktree paths no checkpoint covers: the tree differs from the latest checkpoint and from
 * the target's (and a bounded scan of others — a tree a previous restore put back equals an
 * older checkpoint and is clean). The names come from the latest diff, the most useful list.
 */
async function uncoveredPaths(
  runner: RunnerPort,
  cwd: string,
  sessionId: string,
  settled: SettledCheckpoints,
  target: number,
): Promise<string[]> {
  const latestDiff = await diffPaths(runner, cwd, sessionId, settled.latest);
  if (latestDiff.length === 0) return [];
  const candidates = [...new Set([target, ...settled.indexes.slice().reverse()])].filter(
    (i) => i !== settled.latest,
  );
  for (const index of candidates.slice(0, 20)) {
    if ((await diffPaths(runner, cwd, sessionId, index)).length === 0) return [];
  }
  return latestDiff.map((f) => f.path);
}

const names = (paths: string[]) =>
  paths.slice(0, 8).join(", ") + (paths.length > 8 ? ` and ${paths.length - 8} more` : "");

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Runner-side busy rails the projection cannot see (it lags a just-started turn): nothing
 * may be running on this session, and for a code rewind nothing may be busy in the worktree
 * (a terminal, a checked process, another of this runner's sessions there).
 */
async function runnerBusyRail(
  ctx: RewindContext,
  session: Session,
  needsCode: boolean,
  cwd: string | null,
): Promise<void> {
  const runner = ctx.runnerOf(session.id);
  const status = await runner.request({ name: "runner.status" }).catch((error: unknown) => {
    throw toServiceError(error);
  });
  if (status.sessions.some((s) => s.sessionId === session.id && s.state === "running")) {
    throw conflict("A turn is running on the runner: rewind once it ends.", "turn_running");
  }
  if (!needsCode || !cwd) return;
  const busy = await runner
    .request({ name: "workspace.busy", sessionIds: [session.id], path: cwd })
    .catch((error: unknown) => {
      throw toServiceError(error);
    });
  if (busy.busy) {
    throw conflict(
      "Something is using this worktree (a running turn, terminal or process): stop it or wait for it to finish, then rewind.",
      "workspace_busy",
    );
  }
}

/**
 * The rewind itself (§9): busy rails first, then the target checkpoint confirmed and the
 * tree checked for uncovered changes, the conversation copied, a safety checkpoint taken,
 * the code restored (rolled back whole from the safety checkpoint on any failure), the
 * hosted conversation closed and the resume token swapped to the copy, the divider marked,
 * and a guided compaction started when one was asked for — its failure to start is a notice,
 * never the rewind's failure, which has already happened by then. Until the swap, nothing
 * about the session changes; a copy made but not swapped in is simply left behind, as a
 * fork that loses its race leaves one.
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
  const cwd = needsCode ? workdir() : null;

  await runnerBusyRail(ctx, session, needsCode, cwd);

  let checkpointIndex: number | null = null;
  let settled: SettledCheckpoints | null = null;
  if (needsCode) {
    const target = await targetCheckpoint(ctx, session, at, cwd as string);
    checkpointIndex = target.index;
    settled = target.settled;
    const dirty = await uncoveredPaths(runner, cwd as string, session.id, settled, checkpointIndex);
    if (dirty.length > 0) {
      throw conflict(
        `The worktree has changes no turn checkpoint covers (${names(dirty)}): finish, commit or discard them first — rewinding the code would silently lose them.`,
        "dirty_tree",
      );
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

  let restored: string[] = [];
  let deleted: string[] = [];
  if (needsCode) {
    const safetyIndex = ((settled as SettledCheckpoints).latest ?? -1) + 1;
    await runner
      .request(
        { name: "git.checkpoint", cwd: cwd as string, sessionId: session.id, index: safetyIndex },
        SETTLE_TIMEOUT_MS,
      )
      .catch((error: unknown) => {
        throw toServiceError(error);
      });
    try {
      const result = await runner.request(
        {
          name: "checkpoint.restoreFiles",
          cwd: cwd as string,
          sessionId: session.id,
          index: checkpointIndex as number,
        },
        SETTLE_TIMEOUT_MS,
      );
      restored = result.restored;
      deleted = result.deleted;
    } catch (error) {
      let rolledBack = true;
      let rollbackFailure = "";
      try {
        await runner.request(
          {
            name: "checkpoint.restoreFiles",
            cwd: cwd as string,
            sessionId: session.id,
            index: safetyIndex,
          },
          SETTLE_TIMEOUT_MS,
        );
      } catch (rollbackError) {
        rolledBack = false;
        rollbackFailure = messageOf(rollbackError);
      }
      throw conflict(
        rolledBack
          ? `Restoring the code failed (${messageOf(error)}). The tree was put back from the safety checkpoint taken just before, so nothing was lost. Close whatever holds the files open and try again.`
          : `Restoring the code failed (${messageOf(error)}) and putting the tree back also failed (${rollbackFailure}). The tree may be part-restored; safety checkpoint ${safetyIndex} (taken just before) holds the tree as it was — pick "Checkpoint ${safetyIndex}" in the Diff panel's checkpoint list to put it back.`,
        "restore_failed",
      );
    }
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
  // The divider goes in the then-latest turn: it is appended at the newest position, so
  // attaching it to the (older) target turn would split that turn's timeline in two.
  const latestTurnId = repo.rootTurnIds(session).at(-1) ?? req.turnId;
  const notice = rewindNotice(at, req, summarizeMode, providerName, restored, deleted);
  ctx.store.append([
    agentEventToNewEvent(session.id, {
      type: "item.completed",
      threadId: session.rootThreadId as string,
      turnId: latestTurnId,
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
    try {
      await applyPendingConfig(repo, runner, repo.get(session.id));
      await startCompaction(
        { repo, launcher: ctx.launcher, runnerOf, isStopped: ctx.isStopped },
        repo.get(session.id),
        summarizeMode === "focused" ? req.summarizeFocus : undefined,
      );
    } catch (error) {
      // The rewind itself has happened; a guided summary that cannot start is a notice on
      // top of it (the response still reports the rewind), never a failed rewind.
      ctx.store.append([
        agentEventToNewEvent(session.id, {
          type: "item.completed",
          threadId: session.rootThreadId as string,
          turnId: latestTurnId,
          item: {
            id: `rewind-summary-${randomUUID()}`,
            kind: "notice",
            status: "completed",
            level: "warning",
            code: "rewound_summary_failed",
            message: `The guided summary couldn't start (${messageOf(error)}). The rewind above stands; compact again from Session details if you still want it.`,
            data: { turnId: req.turnId, summarizeMode },
          },
        }),
      ]);
    }
  }

  return {
    turnId: req.turnId,
    scope: req.scope,
    checkpointIndex,
    restored,
    deleted,
    summarizeMode,
  };
}

/**
 * What a code rewind to `turnId` would lose, for the dialog's confirmation (`GET
 * /api/sessions/:id/rewind-preview`): the span between that turn's checkpoint and the latest
 * one (files to restore or delete, untracked creations included) and the dirty paths a code
 * rewind would refuse on. Read-only and advisory — the rewind itself rechecks everything.
 */
export async function rewindPreview(
  ctx: RewindContext,
  session: Session,
  turnId: string,
): Promise<RewindPreviewResponse> {
  const { repo, runnerOf } = ctx;
  const at = rewindTurn(repo, session, { turnId, scope: "code" });
  const cwd = sessionWorkdir(session);
  const runner = runnerOf(session.id);
  const { checkpoints } = await runner
    .request({ name: "checkpoint.list", cwd, sessionId: session.id }, SETTLE_TIMEOUT_MS)
    .catch((error: unknown) => {
      throw toServiceError(error);
    });
  const indexes = checkpoints.map((c) => c.index);
  const latest = indexes.at(-1);
  const target =
    (at.latest ? repo.turnCheckpoint(session.id, turnId) : (at.checkpoint as number)) ?? latest;
  if (target === undefined || latest === undefined || !indexes.includes(target)) {
    return { turnId, checkpointIndex: null, losses: [], dirty: [] };
  }
  const dirty = await uncoveredPaths(runner, cwd, session.id, { indexes, latest }, target);
  if (target === latest) return { turnId, checkpointIndex: target, losses: [], dirty };
  const span = await diffPaths(runner, cwd, session.id, target, latest);
  const losses: RewindPreviewResponse["losses"] = [];
  for (const f of span) {
    if (f.status === "added") losses.push({ path: f.path, change: "delete" });
    else if (f.status === "renamed" || f.status === "copied") {
      if (f.oldPath) losses.push({ path: f.oldPath, change: "restore" });
      losses.push({ path: f.path, change: "delete" });
    } else losses.push({ path: f.path, change: "restore" });
  }
  return { turnId, checkpointIndex: target, losses, dirty };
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
