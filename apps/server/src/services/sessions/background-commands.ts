import {
  agentEventToNewEvent,
  BACKGROUND_LIMIT,
  BACKGROUND_LIMIT_BUSY,
  BACKGROUND_MESSAGE_TAIL,
  BACKGROUND_RUN_NOTICE,
  BACKGROUND_TAIL_LIMIT,
  type BackgroundCommand,
  backgroundRunItemId,
  type ItemOf,
  type Project,
  type RawEventEnvelope,
  type Session,
  type UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import type { ArtifactService } from "../artifacts";
import { errorMessage } from "../errors";
import type { RunnerPort } from "../runner-port";
import { duration } from "./checks";
import type { SessionRepo } from "./repo";

const RUNNER_TIMEOUT_MS = 30_000;
/** Session statuses a completion never wakes: the session is over, or being ended. */
const NO_WAKE = new Set(["completed", "failed", "stopped"]);

export interface BackgroundCommandsDeps {
  store: EventStore;
  repo: SessionRepo;
  /** The session's project, for its agent environment setting (`agentCiEnv`). */
  project: (projectId: string) => Project | undefined;
  /** The runner that hosts the session. */
  runnerOf: (sessionId: string) => RunnerPort;
  /** Send CodeDen's message to the session, starting a turn (queued while one runs). */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  /** The machine is busy (performance mode, #8): the concurrent cap drops to 1. */
  busy: (sessionId: string) => boolean;
  /** Stores the full log of a command whose output outgrew the transcript tail. */
  artifacts: Pick<ArtifactService, "save">;
  log?: (message: string) => void;
}

/** A command this server started, with the turn its completion card belongs to. */
interface Tracked {
  sessionId: string;
  turnId?: string;
  running: boolean;
}

/**
 * Background commands (#86, DESIGN §7.1), the server's half. The runner owns each process
 * tree; this service starts commands for the `run_background` tool under the per-session cap
 * (2 concurrent, 1 while the machine is busy), and turns each stored `background.completed`
 * into the completion card in the transcript (the tail; the full log as an artifact) and a
 * `codeden` wake message — queued behind a running turn, starting one between turns, so the
 * session (and through its next turn, its PM) hears about the result instead of blocking on
 * it. A stopped command wakes nobody: stopping is the user or the agent acting, not news.
 * Tracking is in memory, like check runs: after a restart a completion for an untracked
 * command is still carded and sent, from the event alone.
 */
export class BackgroundCommands {
  private readonly tracked = new Map<string, Tracked>();
  private readonly handled = new Set<string>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(private readonly deps: BackgroundCommandsDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
  }

  /** How many of the session's tracked commands are still running. */
  running(sessionId: string): number {
    let n = 0;
    for (const t of this.tracked.values()) {
      if (t.sessionId === sessionId && t.running) n++;
    }
    return n;
  }

  /** The concurrent cap for a session now: fewer while the machine is busy (#8). */
  limit(sessionId: string): number {
    return this.deps.busy(sessionId) ? BACKGROUND_LIMIT_BUSY : BACKGROUND_LIMIT;
  }

  /** Start a command on the session's runner; answers at once with its snapshot. */
  async startCommand(
    sessionId: string,
    req: { command: string; label?: string; timeoutMs?: number },
  ): Promise<BackgroundCommand> {
    const session = this.deps.repo.get(sessionId);
    const limit = this.limit(sessionId);
    if (this.running(sessionId) >= limit) {
      throw new Error(
        `Background command limit reached: at most ${limit} concurrent per session` +
          `${limit === BACKGROUND_LIMIT_BUSY ? " (the machine is busy, so the limit is lower)" : ""}. ` +
          `Stop one with background_stop, or wait for one to finish.`,
      );
    }
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    let command: BackgroundCommand;
    try {
      command = await this.deps.runnerOf(sessionId).request(
        {
          name: "background.start",
          sessionId,
          cwd: session.cwd,
          command: req.command,
          ...(req.label ? { label: req.label } : {}),
          ...(req.timeoutMs ? { timeoutMs: req.timeoutMs } : {}),
          limit,
          ...(project?.agentCiEnv === false ? { ciEnv: false } : {}),
        },
        RUNNER_TIMEOUT_MS,
      );
    } catch (error) {
      throw new Error(errorMessage(error));
    }
    this.tracked.set(command.id, {
      sessionId,
      turnId: this.deps.repo.rootTurnIds(session).at(-1),
      running: command.state === "running",
    });
    return command;
  }

  /** A command's snapshot from its runner (unknown to this server: still asked of the runner). */
  async poll(sessionId: string, commandId: string): Promise<BackgroundCommand> {
    let command: BackgroundCommand;
    try {
      command = await this.deps
        .runnerOf(sessionId)
        .request({ name: "background.poll", sessionId, commandId }, RUNNER_TIMEOUT_MS);
    } catch (error) {
      throw new Error(errorMessage(error));
    }
    this.noteState(command);
    return command;
  }

  /** Kill a command's tree on its runner. */
  async stopCommand(sessionId: string, commandId: string): Promise<BackgroundCommand> {
    let command: BackgroundCommand;
    try {
      command = await this.deps
        .runnerOf(sessionId)
        .request({ name: "background.stop", sessionId, commandId }, RUNNER_TIMEOUT_MS);
    } catch (error) {
      throw new Error(errorMessage(error));
    }
    this.noteState(command);
    return command;
  }

  /**
   * Stop between turns (the composer's Stop, `SessionService.interrupt`): kill the session's
   * background trees and say so, like a running check. False when the session runs a turn (its
   * backgrounds keep running — the turn's interrupt is the provider's) or has none running.
   */
  async stopIfIdle(sessionId: string): Promise<boolean> {
    const session = this.deps.repo.find(sessionId)?.session;
    if (session?.status !== "idle") return false;
    if (this.running(sessionId) === 0) return false;
    try {
      await this.deps
        .runnerOf(sessionId)
        .request({ name: "background.stopSession", sessionId }, RUNNER_TIMEOUT_MS);
    } catch (error) {
      this.deps.log?.(`background commands for ${sessionId}: stop: ${errorMessage(error)}`);
    }
    for (const t of this.tracked.values()) {
      if (t.sessionId === sessionId) t.running = false;
    }
    return true;
  }

  private noteState(command: BackgroundCommand): void {
    const tracked = this.tracked.get(command.id);
    if (tracked) tracked.running = command.state === "running";
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (e.type === "background.completed" && e.sessionId) {
        const { command, output } = e.payload as {
          command: BackgroundCommand;
          output: string;
        };
        void this.onCompleted(e.sessionId, command, output);
      } else if (e.type === "session.updated" && e.sessionId) {
        const { session } = e.payload as { session: Session };
        if (session.archivedAt) this.forget(e.sessionId);
      }
    }
  }

  private forget(sessionId: string): void {
    for (const [id, t] of this.tracked) {
      if (t.sessionId === sessionId) this.tracked.delete(id);
    }
  }

  /** A command ended: artifact its full log, card it in its turn, and wake the session. */
  private async onCompleted(
    sessionId: string,
    command: BackgroundCommand,
    output: string,
  ): Promise<void> {
    if (this.stopped || this.handled.has(command.id)) return;
    this.handled.add(command.id);
    const tracked = this.tracked.get(command.id);
    this.tracked.delete(command.id);
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session) return;

    let carded = command;
    if (output.length > BACKGROUND_TAIL_LIMIT) {
      try {
        const artifact = this.deps.artifacts.save({
          bytes: Buffer.from(output, "utf8"),
          name: `${command.label}.log`,
          mediaType: "text/plain",
          kind: "file",
          projectId: session.projectId ?? null,
          sessionId,
        });
        carded = { ...command, outputRef: artifact.id };
      } catch (error) {
        this.deps.log?.(`background ${command.id}: log artifact: ${errorMessage(error)}`);
      }
    }

    const turnId = tracked?.turnId ?? this.deps.repo.rootTurnIds(session).at(-1);
    if (turnId && session.rootThreadId && !session.archivedAt) {
      const item: ItemOf<"notice"> = {
        id: backgroundRunItemId(command.id),
        kind: "notice",
        status: "completed",
        level: carded.state === "completed" ? "info" : "warning",
        code: BACKGROUND_RUN_NOTICE,
        message: backgroundMessage(carded),
        data: { command: carded },
      };
      try {
        this.deps.store.append([
          agentEventToNewEvent(sessionId, {
            type: "item.completed",
            threadId: session.rootThreadId,
            turnId,
            item,
          }),
        ]);
      } catch (error) {
        this.deps.log?.(`background ${command.id}: card: ${errorMessage(error)}`);
      }
    }

    // A stopped command is the user's or the agent's own act, and a finished or archived
    // session has nobody to wake: the card above is the record.
    if (command.state === "stopped" || session.archivedAt || NO_WAKE.has(session.status)) return;
    try {
      await this.deps.send(sessionId, {
        text: backgroundWakeText(carded),
        attachments: [],
        from: "codeden",
      });
    } catch (error) {
      this.deps.log?.(`background ${command.id}: wake: ${errorMessage(error)}`);
    }
  }
}

/** How a command ended, in one line: "completed (exit 0) after 12s". */
function ending(command: BackgroundCommand): string {
  const after = command.durationMs === undefined ? "" : ` after ${duration(command.durationMs)}`;
  switch (command.state) {
    case "completed":
      return `completed (exit ${command.exitCode ?? 0})${after}`;
    case "failed":
      return `failed (exit ${command.exitCode ?? "?"})${after}`;
    case "timed_out":
      return `timed out and was killed${after}`;
    case "stopped":
      return `was stopped${after}`;
    case "running":
      return "is running";
  }
}

/** The completion card's one-line summary. */
export function backgroundMessage(command: BackgroundCommand): string {
  return `Background command \`${command.label}\` ${ending(command)}`;
}

/**
 * The `codeden` wake message after a command ends: how it ended and the end of its output (the
 * transcript tail, at most `BACKGROUND_MESSAGE_TAIL`), with the full log's artifact named when
 * the output outgrew the tail. Fenced longer than any backtick run in the output.
 */
export function backgroundWakeText(command: BackgroundCommand): string {
  const lines = [
    `Your background command \`${command.label}\` ${ending(command)}: \`${command.command}\`.`,
  ];
  const output = command.outputTail.trim();
  if (output) {
    const tail =
      output.length > BACKGROUND_MESSAGE_TAIL ? output.slice(-BACKGROUND_MESSAGE_TAIL) : output;
    const fence = "`".repeat(Math.max(3, ...[...tail.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    lines.push(
      "",
      tail.length < output.length || command.outputTruncated
        ? "The end of its output:"
        : "Its output:",
      fence,
      tail,
      fence,
    );
  } else {
    lines.push("", "(no output)");
  }
  if (command.outputRef) {
    lines.push("", `The full log is saved as an artifact (${command.outputRef}).`);
  }
  return lines.join("\n");
}
