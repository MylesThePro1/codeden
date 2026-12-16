import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import {
  BACKGROUND_DEFAULT_TIMEOUT_MS,
  BACKGROUND_FULL_LIMIT,
  BACKGROUND_LIMIT,
  BACKGROUND_TAIL_LIMIT,
  type BackgroundCommand,
  backgroundGlobalLimitForCores,
  backgroundLabel,
  type RunnerCommandOf,
  type RunnerEvent,
} from "@codeden/contracts";
import { CommandError } from "../errors";
import { cwdMissing } from "../git/exec";
import type { ProcessSupervisor } from "../process/supervisor";
import {
  isAlive,
  killProcess,
  killTreeAndOrphans,
  type ProcessLife,
  processRows,
  treeIn,
} from "../process/tree";

/** Finished commands kept per session for polling afterwards; older ones are forgotten. */
const RETAINED_FINISHED = 20;
/**
 * How often the registry snapshots what each running command has started. A grandchild whose
 * parent exits is unreachable from the shell's pid later (its parent id names a dead process),
 * so — like the session-stop sweep's cut-off set (§7) — descendants are remembered while they
 * can still be seen, and ended by pid (start-time checked) when the session stops.
 */
const SNAPSHOT_MS = 4_000;
/** Snapshots soon after spawn, for commands whose tree settles (or settles out) quickly. */
const FIRST_SNAPSHOT_MS = [250, 1_000, 2_500];
/** Slack when comparing a remembered pid's start time with its command's life (see `treeIn`). */
const START_SLACK_MS = 1_000;

/**
 * The runner's background-command registry (#86, DESIGN §7.1): shell commands an agent starts
 * without blocking its turn, in the session's folder. The runner owns each process tree the way
 * it owns checks and terminals: a command runs to its own exit (its timeout kills the tree),
 * output is held as a tail plus the full log the server artifacts, and `background.completed`
 * is emitted whenever it ends — between turns, while the server is away (journaled). `stop`
 * and a session stop kill the whole tree, orphans included, and nothing is left running when
 * the session goes: the #6 cleanup semantics, made explicit instead of swept for.
 */
export class BackgroundRegistry {
  private readonly entries = new Map<string, Entry>();
  private snapshotTimer: NodeJS.Timeout | undefined;
  private ticking = false;

  private readonly globalLimit: number;

  constructor(
    private readonly supervisor: ProcessSupervisor,
    private readonly emit: (event: RunnerEvent) => void,
    private readonly env: NodeJS.ProcessEnv = process.env,
    opts: { globalLimit?: number } = {},
  ) {
    this.globalLimit = opts.globalLimit ?? backgroundGlobalLimitForCores(availableParallelism());
  }

  start(cmd: RunnerCommandOf<"background.start">): BackgroundCommand {
    if (!existsSync(cmd.cwd)) throw cwdMissing(cmd.cwd);
    const limit = cmd.limit ?? BACKGROUND_LIMIT;
    if (this.runningCount(cmd.sessionId) >= limit) {
      throw new CommandError(
        "background_cap",
        `Background command limit reached: at most ${limit} concurrent per session` +
          `${limit === BACKGROUND_LIMIT ? "" : " (the machine is busy, so the limit is lower)"}. ` +
          `Stop one with background_stop, or wait for one to finish.`,
      );
    }
    // The box-wide lane (#86 review): per-session caps alone would let 30 sessions start 60
    // builds at once. The server computes the bound; this runner's own default stands when it
    // does not (a direct command, or a runner the server has not configured for backgrounds).
    const globalLimit = cmd.globalLimit ?? this.globalLimit;
    if (this.runningCount() >= globalLimit) {
      throw new CommandError(
        "background_global_cap",
        `Background command limit reached across all sessions: at most ${globalLimit} background ` +
          `commands on this machine at once (the box-wide background lane). Wait for one to ` +
          `finish, or stop one with background_stop.`,
      );
    }
    const startedMs = Date.now();
    const entry: Entry = {
      id: `bg-${randomUUID()}`,
      sessionId: cmd.sessionId,
      cwd: cmd.cwd,
      command: cmd.command,
      label: backgroundLabel(cmd.command, cmd.label),
      startedAt: new Date(startedMs).toISOString(),
      startedMs,
      state: "running",
      exitCode: null,
      abort: new AbortController(),
      // Replaced synchronously below, before `start` returns.
      done: Promise.resolve({ exitCode: null, timedOut: false }),
      tail: "",
      totalChars: 0,
      full: "",
      stopRequested: false,
      finalized: false,
      treeKilled: false,
      seen: new Set<number>(),
      snapshotTimers: [],
      snapshottedOnOutput: false,
    };
    this.entries.set(entry.id, entry);
    entry.done = this.supervisor.runShell(cmd.command, {
      cwd: cmd.cwd,
      timeoutMs: cmd.timeoutMs ?? BACKGROUND_DEFAULT_TIMEOUT_MS,
      // Like an agent's shell (§4.2) and checks: tools behave as in CI, never wait on a prompt.
      env: cmd.ciEnv === false ? {} : { CI: this.env.CI || "true" },
      label: `background: ${entry.label}`,
      signal: entry.abort.signal,
      onSpawn: (pid, life) => {
        entry.pid = pid;
        entry.life = life;
      },
      onOutput: (chunk) => {
        // The first output often marks a tree just built (a child spawned, a line printed):
        // snapshot now, while every link of it is still alive to be seen.
        if (!entry.snapshottedOnOutput) {
          entry.snapshottedOnOutput = true;
          void this.tick();
        }
        entry.totalChars += chunk.length;
        entry.tail = (entry.tail + chunk).slice(-BACKGROUND_TAIL_LIMIT);
        if (entry.full.length < BACKGROUND_FULL_LIMIT) {
          entry.full = (entry.full + chunk).slice(-BACKGROUND_FULL_LIMIT);
        }
      },
    });
    void entry.done.then((result) => this.finalize(entry, result));
    for (const ms of FIRST_SNAPSHOT_MS) {
      const timer = setTimeout(() => void this.tick(), ms);
      timer.unref();
      entry.snapshotTimers.push(timer);
    }
    this.armTicker();
    return this.snapshot(entry);
  }

  poll(sessionId: string, commandId: string): BackgroundCommand {
    return this.snapshot(this.entry(sessionId, commandId));
  }

  /** Kill the command's tree (running or left behind) and answer with its final snapshot. */
  async stop(sessionId: string, commandId: string): Promise<BackgroundCommand> {
    const entry = this.entry(sessionId, commandId);
    await this.stopEntry(entry);
    return this.snapshot(entry);
  }

  /**
   * Kill every tree this session still has: the running commands aborted, and whatever a
   * finished command left running ended with it. Returns how many were running.
   */
  async stopSession(sessionId: string): Promise<number> {
    const mine = [...this.entries.values()].filter((e) => e.sessionId === sessionId);
    const running = mine.filter((e) => e.state === "running");
    await Promise.all(mine.map((e) => this.stopEntry(e)));
    return running.length;
  }

  /** Runner shutdown: no background tree outlives the runner. */
  async killAll(): Promise<void> {
    clearInterval(this.snapshotTimer);
    this.snapshotTimer = undefined;
    await Promise.all(
      [...this.entries.values()].map((e) => this.stopEntry(e).catch(() => undefined)),
    );
    this.entries.clear();
  }

  private entry(sessionId: string, commandId: string): Entry {
    const entry = this.entries.get(commandId);
    if (!entry || entry.sessionId !== sessionId) {
      throw new CommandError(
        "unknown_background_command",
        `No background command ${commandId} for this session`,
      );
    }
    return entry;
  }

  /** Whether a command runs for this session now (idle suspension must not cut under it, #99). */
  isBusy(sessionId: string): boolean {
    return this.runningCount(sessionId) > 0;
  }

  private runningCount(sessionId?: string): number {
    let n = 0;
    for (const entry of this.entries.values()) {
      if ((sessionId === undefined || entry.sessionId === sessionId) && entry.state === "running")
        n++;
    }
    return n;
  }

  /** Every command this registry knows (one session's, or all): the server's restart reconcile. */
  list(sessionId?: string): BackgroundCommand[] {
    return [...this.entries.values()]
      .filter((e) => sessionId === undefined || e.sessionId === sessionId)
      .sort((a, b) => a.startedMs - b.startedMs)
      .map((e) => this.snapshot(e));
  }

  /** Start the shared descendant snapshot ticker (one process-table read for all commands). */
  private armTicker(): void {
    if (this.snapshotTimer) return;
    this.snapshotTimer = setInterval(() => void this.tick(), SNAPSHOT_MS);
    this.snapshotTimer.unref();
  }

  /**
   * Remember what each running command's tree currently includes, by pid. One table read per
   * tick however many commands run; a tick still running is skipped, never queued.
   */
  private async tick(): Promise<void> {
    if (this.ticking) return;
    const running = [...this.entries.values()].filter(
      (e) => e.state === "running" && e.pid !== undefined && e.life,
    );
    if (running.length === 0) {
      clearInterval(this.snapshotTimer);
      this.snapshotTimer = undefined;
      return;
    }
    this.ticking = true;
    try {
      const rows = await processRows().catch(() => undefined);
      if (!rows) return;
      for (const entry of running) {
        for (const pid of treeIn(rows, entry.pid as number, {
          checkStarts: process.platform === "win32",
          root: entry.life,
        })) {
          entry.seen.add(pid);
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  /** Abort a running command, wait for its end, then end whatever its tree left behind. */
  private async stopEntry(entry: Entry): Promise<void> {
    for (const timer of entry.snapshotTimers) clearTimeout(timer);
    const wasRunning = entry.state === "running";
    if (wasRunning) {
      entry.stopRequested = true;
      entry.abort.abort();
    }
    await entry.done.catch(() => undefined);
    if (entry.treeKilled || entry.pid === undefined || !entry.life) return;
    entry.treeKilled = true;
    // A running command's abort already ended its tree in the supervisor, before its result
    // settled — but that table read can miss a grandchild whose parent exited before the
    // abort (unreachable from the shell's pid by then). The descendants remembered from
    // snapshots while it ran are ended by pid + start time in every case (#86 review).
    if (!wasRunning) {
      await killTreeAndOrphans(entry.pid, entry.life).catch(() => undefined);
    }
    await this.killSeen(entry);
  }

  /**
   * End the descendants remembered from snapshots that still run and still are the processes
   * remembered: on Windows a pid is reused, so the start time must fall in the command's life.
   */
  private async killSeen(entry: Entry): Promise<void> {
    if (entry.seen.size === 0 || !entry.life) return;
    const rows = await processRows().catch(() => []);
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    for (const pid of entry.seen) {
      if (pid === entry.pid || !isAlive(pid)) continue;
      const row = byPid.get(pid);
      if (!row) continue;
      if (row.startedAt !== null && row.startedAt < entry.life.startedAt - START_SLACK_MS) {
        continue;
      }
      killProcess(pid);
    }
  }

  /** The command ended (or was killed): fix its final state and tell the server, once. */
  private finalize(
    entry: Entry,
    result: { exitCode: number | null; timedOut: boolean; cancelled?: boolean },
  ): void {
    if (entry.finalized) return;
    entry.finalized = true;
    for (const timer of entry.snapshotTimers) clearTimeout(timer);
    const killed = result.timedOut || result.cancelled === true || entry.stopRequested;
    entry.state =
      entry.stopRequested || result.cancelled === true
        ? "stopped"
        : result.timedOut
          ? "timed_out"
          : result.exitCode === 0
            ? "completed"
            : "failed";
    entry.exitCode = killed ? null : result.exitCode;
    entry.endedAt = new Date().toISOString();
    entry.durationMs = Date.now() - entry.startedMs;
    this.emit({
      kind: "background.completed",
      sessionId: entry.sessionId,
      command: this.snapshot(entry),
      output: entry.full,
    });
    this.prune(entry.sessionId);
  }

  /** Forget the oldest finished commands of a session past the retained few. */
  private prune(sessionId: string): void {
    const finished = [...this.entries.values()].filter(
      (e) => e.sessionId === sessionId && e.state !== "running",
    );
    for (const entry of finished.slice(0, Math.max(0, finished.length - RETAINED_FINISHED))) {
      this.entries.delete(entry.id);
    }
  }

  private snapshot(entry: Entry): BackgroundCommand {
    return {
      id: entry.id,
      sessionId: entry.sessionId,
      label: entry.label,
      command: entry.command,
      state: entry.state,
      startedAt: entry.startedAt,
      ...(entry.endedAt ? { endedAt: entry.endedAt } : {}),
      exitCode: entry.exitCode,
      ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
      outputTail: entry.tail,
      ...(entry.totalChars > entry.tail.length ? { outputTruncated: true } : {}),
      outputChars: entry.totalChars,
      ...(entry.pid !== undefined ? { pid: entry.pid } : {}),
    };
  }
}

interface Entry {
  id: string;
  sessionId: string;
  cwd: string;
  command: string;
  label: string;
  startedAt: string;
  startedMs: number;
  state: BackgroundCommand["state"];
  exitCode: number | null;
  endedAt?: string;
  durationMs?: number;
  pid?: number;
  life?: ProcessLife;
  abort: AbortController;
  done: Promise<{ exitCode: number | null; timedOut: boolean; cancelled?: boolean }>;
  tail: string;
  totalChars: number;
  full: string;
  stopRequested: boolean;
  finalized: boolean;
  treeKilled: boolean;
  /** Descendant pids remembered from snapshots while the command ran. */
  seen: Set<number>;
  snapshotTimers: NodeJS.Timeout[];
  snapshottedOnOutput: boolean;
}
