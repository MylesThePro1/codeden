import { availableParallelism } from "node:os";
import {
  agentEventToNewEvent,
  BACKGROUND_LIMIT,
  BACKGROUND_LIMIT_BUSY,
  BACKGROUND_MESSAGE_TAIL,
  BACKGROUND_RUN_NOTICE,
  BACKGROUND_TAIL_LIMIT,
  type BackgroundCommand,
  backgroundGlobalLimitForCores,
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
import { checkTerminalRun } from "./terminal-run-guard.fork";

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
  /** The box-wide background lane (#86 review): cores−1 by default, `CODEDEN_BACKGROUND_GLOBAL` to override. */
  globalLimit: () => number;
  /** Stores the full log of a command whose output outgrew the transcript tail. */
  artifacts: Pick<ArtifactService, "save">;
  /** CodeDen's home, for the risk classifier (secrets/credential paths). */
  codedenHome: string;
  log?: (message: string) => void;
}

/** A command this server started, with the turn its completion card belongs to. */
interface Tracked {
  sessionId: string;
  turnId?: string;
  running: boolean;
  label: string;
  command: string;
  startedAt: string;
}

/**
 * The box-wide background lane for this machine: `CODEDEN_BACKGROUND_GLOBAL` when set to a
 * positive integer (an operator sizing the lanes), else one per core but one for the box
 * itself (`backgroundGlobalLimitForCores`, 5 on a 6-core machine).
 */
export function defaultBackgroundGlobalLimit(
  cores: number = availableParallelism(),
  env: NodeJS.ProcessEnv = process.env,
): number {
  const fromEnv = Number(env.CODEDEN_BACKGROUND_GLOBAL);
  return Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : backgroundGlobalLimitForCores(cores);
}

/**
 * Background commands (#86, DESIGN §7.1), the server's half. The runner owns each process
 * tree; this service starts commands for the `run_background` tool under both caps — per
 * session (2 concurrent, 1 while the machine is busy) and the box-wide lane (`globalLimit()`,
 * cores−1 by default) — and turns each stored `background.completed` into the completion card
 * in the transcript (the tail; the full log as an artifact) and a `codeden` wake message —
 * queued behind a running turn, starting one between turns, so the session (and through its
 * next turn, its PM) hears about the result instead of blocking on it. A stopped command
 * wakes nobody: stopping is the user or the agent acting, not news.
 *
 * Tracking is in memory, like check runs, with kill-or-adopt semantics on a runner reconnect
 * (`onRunnerReady`, #86 review): commands the runner still runs are adopted into tracking
 * (their completions, caps and stops then work as if this server had started them), and
 * tracked commands the runner no longer knows ended with the restart — they are closed out
 * with a synthesized completion card and wake instead of haunting the caps as phantoms. A
 * graceful runner shutdown kills every tree, so an adopted command is always a live one; a
 * completion for an untracked command is still carded and sent, from the event alone.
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

  /** How many tracked commands run across all sessions (the server's view of the lane). */
  runningAll(): number {
    let n = 0;
    for (const t of this.tracked.values()) if (t.running) n++;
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
    const check = checkTerminalRun(session, req.command, this.deps.codedenHome);
    if (check.decision === "deny") {
      throw new Error(check.reason ?? "Background command not allowed in this session");
    }
    // Risky but the session never asks (unrestricted): pre-approved, like any other command.
    if (check.decision === "ask" && session.autonomy !== "unrestricted") {
      throw new Error(
        `Background command needs approval and cannot run unattended: ${check.reason ?? "risky command"}`,
      );
    }
    const limit = this.limit(sessionId);
    if (this.running(sessionId) >= limit) {
      throw new Error(
        `Background command limit reached: at most ${limit} concurrent per session` +
          `${limit === BACKGROUND_LIMIT_BUSY ? " (the machine is busy, so the limit is lower)" : ""}. ` +
          `Stop one with background_stop, or wait for one to finish.`,
      );
    }
    const globalLimit = this.deps.globalLimit();
    if (this.runningAll() >= globalLimit) {
      throw new Error(
        `Background command limit reached across all sessions: at most ${globalLimit} background ` +
          `commands on this machine at once (the box-wide background lane). Wait for one to ` +
          `finish, or stop one with background_stop.`,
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
          globalLimit,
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
      label: command.label,
      command: command.command,
      startedAt: command.startedAt,
    });
    return command;
  }

  /**
   * A command's snapshot from its runner (unknown to this server: still asked of the runner).
   * A tracked command the runner no longer knows ended with the runner's restart: it is
   * closed out (card + wake) and its final snapshot synthesized, never left a phantom.
   */
  async poll(sessionId: string, commandId: string): Promise<BackgroundCommand> {
    let command: BackgroundCommand;
    try {
      command = await this.deps
        .runnerOf(sessionId)
        .request({ name: "background.poll", sessionId, commandId }, RUNNER_TIMEOUT_MS);
    } catch (error) {
      const gone = this.synthesizeIfGone(sessionId, commandId, error);
      if (gone) return gone;
      throw new Error(errorMessage(error));
    }
    this.noteState(command);
    return command;
  }

  /** Kill a command's tree on its runner (a command the runner lost is closed out, as poll). */
  async stopCommand(sessionId: string, commandId: string): Promise<BackgroundCommand> {
    let command: BackgroundCommand;
    try {
      command = await this.deps
        .runnerOf(sessionId)
        .request({ name: "background.stop", sessionId, commandId }, RUNNER_TIMEOUT_MS);
    } catch (error) {
      const gone = this.synthesizeIfGone(sessionId, commandId, error);
      if (gone) return gone;
      throw new Error(errorMessage(error));
    }
    this.noteState(command);
    return command;
  }

  /**
   * The composer's Stop (`SessionService.interrupt`): kill the session's background trees in
   * every case — between turns like a running check, and during a turn beside the provider's
   * interrupt (the caller sends that itself when a turn runs). The runner is asked whenever
   * this server tracks a running command, and always between turns (idle), where this
   * server's in-memory tracking may be stale after a restart: the runner's `stopSession` is
   * authoritative and a no-op when it has none. True when anything was running and stopped.
   */
  async stopForInterrupt(sessionId: string): Promise<boolean> {
    const trackedRunning = this.running(sessionId);
    const session = this.deps.repo.find(sessionId)?.session;
    if (trackedRunning === 0 && session?.status !== "idle") return false;
    let stopped = 0;
    try {
      const result = await this.deps
        .runnerOf(sessionId)
        .request({ name: "background.stopSession", sessionId }, RUNNER_TIMEOUT_MS);
      stopped = result.stopped;
    } catch (error) {
      this.deps.log?.(`background commands for ${sessionId}: stop: ${errorMessage(error)}`);
    }
    for (const t of this.tracked.values()) {
      if (t.sessionId === sessionId) t.running = false;
    }
    return stopped > 0 || trackedRunning > 0;
  }

  /**
   * A runner (re)connected: reconcile tracking with what it actually runs (kill-or-adopt,
   * #86 review). Commands on the runner this server does not track are adopted; tracked
   * commands it no longer knows are closed out as ended with the restart. Best effort per
   * runner: an unreachable one is retried on its next reconnect, and polls reconcile lazily.
   */
  async onRunnerReady(): Promise<void> {
    // Every runner that could host a background command, by the sessions routed to it:
    // tracked ones, plus every not-ended session a server restart may have lost track of.
    const byRunner = new Map<RunnerPort, Set<string>>();
    const consider = (sessionId: string) => {
      const port = this.deps.runnerOf(sessionId);
      const ids = byRunner.get(port) ?? new Set<string>();
      ids.add(sessionId);
      byRunner.set(port, ids);
    };
    for (const t of this.tracked.values()) if (t.running) consider(t.sessionId);
    for (const session of this.deps.repo.list({
      status: ["idle", "running", "waiting", "interrupted", "failed", "completed"],
    })) {
      if (!session.archivedAt) consider(session.id);
    }
    for (const [port, sessionIds] of byRunner) {
      try {
        const { commands } = await port.request({ name: "background.list" }, RUNNER_TIMEOUT_MS);
        const live = new Set(commands.map((c) => c.id));
        for (const command of commands) {
          if (command.state !== "running" || this.tracked.has(command.id)) continue;
          if (this.deps.repo.find(command.sessionId)?.session.archivedAt) continue;
          this.tracked.set(command.id, {
            sessionId: command.sessionId,
            running: true,
            label: command.label,
            command: command.command,
            startedAt: command.startedAt,
          });
        }
        for (const [id, t] of [...this.tracked]) {
          if (t.running && sessionIds.has(t.sessionId) && !live.has(id)) {
            this.synthesizeEnd(t, id);
          }
        }
      } catch (error) {
        this.deps.log?.(
          `background commands on a reconnected runner: reconcile: ${errorMessage(error)}`,
        );
      }
    }
  }

  /**
   * The runner says this tracked command is gone (it ended with the runner's restart):
   * synthesize its final snapshot and close it out. Null when the error says something else,
   * or the command was never tracked here.
   */
  private synthesizeIfGone(
    sessionId: string,
    commandId: string,
    error: unknown,
  ): BackgroundCommand | null {
    if ((error as { code?: unknown })?.code !== "unknown_background_command") return null;
    const tracked = this.tracked.get(commandId);
    if (!tracked || tracked.sessionId !== sessionId) return null;
    return this.synthesizeEnd(tracked, commandId);
  }

  /** Close out a tracked command the runner lost: a failed end with no exit code, carded + woken. */
  private synthesizeEnd(tracked: Tracked, commandId: string): BackgroundCommand {
    const command: BackgroundCommand = {
      id: commandId,
      sessionId: tracked.sessionId,
      label: tracked.label,
      command: tracked.command,
      state: "failed",
      startedAt: tracked.startedAt,
      endedAt: new Date().toISOString(),
      exitCode: null,
      outputTail: "",
      outputChars: 0,
    };
    void this.onCompleted(tracked.sessionId, command, "");
    return command;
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
      // A null exit code here is a synthesized end (the runner restarted, #86 review).
      return command.exitCode === null
        ? `did not finish (the runner restarted)${after}`
        : `failed (exit ${command.exitCode})${after}`;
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
