import { existsSync } from "node:fs";
import { availableParallelism, freemem } from "node:os";
import {
  type AgentEvent,
  adaptiveStartBudgetMs,
  type McpServerConfig,
  type ProviderCapabilities,
  type Role,
  type RunnerCommandOf,
  type RunnerEvent,
  type RunnerSessionInfo,
  type SessionOptions,
  StartLatencyWindow,
  startTimeoutDetail,
} from "@codeden/contracts";
import {
  type ProviderAdapter,
  type ProviderRegistry,
  type ProviderSession,
  ProviderSessionError,
} from "@codeden/providers";
import { CommandError } from "./errors";
import { createCheckpoint, nextCheckpointIndex } from "./git/checkpoints";
import { cwdMissing, isWorkTree } from "./git/exec";
import type { LazyMcpHost } from "./mcp/lazy-host";
import { agentSessionOptions } from "./session-env";
import { syncSharedSkills } from "./workspace/shared-skills";

export { CommandError };

interface Hosted {
  providerId: string;
  session: ProviderSession;
  state: RunnerSessionInfo["state"];
  rootThreadId: string | undefined;
  cwd: string;
  checkpoints: boolean;
  /** Serializes checkpoint writes for this session. */
  checkpointChain: Promise<void>;
  /** Why the session is closing, reported with its exit event. */
  closeReason?: "stopped" | "runner_exit" | "rewound";
  /** A running turn was interrupted by a drain: report it as a runner restart. */
  drainInterrupted: boolean;
  /** A root turn was running when the runner started closing the session. */
  turnCutOff: boolean;
  /** `compact` asked for a compaction: the next root turn to start is it (`kind: "compact"`). */
  compactPending?: boolean;
  /** A goal continue message (#85) is on its way: the next root turn is it (`kind: "goal"`). */
  goalPending?: boolean;
  /** The root turn compacting the conversation now, if one is. */
  compactTurnId?: string;
  /** Its process was released while idle (#99); the next send reopens it through resume. */
  suspended: boolean;
  /** When it last turned, was sent to, or was configured (idle-suspension clock, #99). */
  lastActivityAt: number;
  /** Idle this long before suspending (0: never), from its start options or the host default. */
  idleSuspendMs: number;
  /** Resolves when the pump has ended this session (a rewind waits for it before returning). */
  done: Promise<void>;
  resolveDone: () => void;
}

/** A steer during a compaction (the server answers the same when it knows first). */
const COMPACTING =
  "The conversation is being compacted, so there is no turn to steer. Send the message instead: it waits in the queue and goes once the compaction ends.";

export interface SessionHostOptions {
  log?: (message: string) => void;
  /**
   * The lazy MCP host (#92), loaded on first use (its MCP client SDK must not slow runner start),
   * for providers with `capabilities.mcpLazyStart`: their injected stdio servers are handed to
   * the host and reach the provider as HTTP endpoints instead, started on first tool call.
   */
  lazyMcp?: {
    load: () => Promise<LazyMcpHost>;
    peek: () => LazyMcpHost | undefined;
    baseUrl: () => string;
  };
  /**
   * Idle time after which a hosted session suspends (#99), when its start options don't say.
   * Default 15 minutes. The server sends `SessionOptions.idleSuspendMs` per session (0 for
   * exempt roles, from Settings), which wins.
   */
  idleSuspendMs?: number;
  /** Roles never suspended when their start options don't say (default orchestrator, pm). */
  idleSuspendExemptRoles?: readonly Role[];
  /** How often idle sessions are checked for suspension; 0 turns the sweep off. Default 30 s. */
  idleSuspendSweepMs?: number;
  /**
   * Free memory (MiB) kept in reserve on this machine (#99): below it, idle sessions suspend
   * longest-idle first, ahead of their idle time. 0/absent turns the pressure trigger off.
   * A function is re-read each sweep, so a pushed setting takes effect without a restart.
   */
  idleSuspendMemoryReserveMiB?: number | (() => number | undefined);
  /** Free memory of this machine in bytes (tests inject a reading). Default `os.freemem()`. */
  freeMemoryBytes?: () => number;
  /** Runner-owned background work for a session (a running check, a #86 tree): never suspend under it. */
  backgroundBusy?: (sessionId: string) => boolean;
  /** Clock for idle accounting (tests). Default `Date.now`. */
  now?: () => number;
  /**
   * Floor for the runner's own `openSession` budget when the server sends none (#114);
   * tests shorten it. The budget grows with measured open latency, concurrent openings
   * and a small core count (see `adaptiveStartBudgetMs`).
   */
  openTimeoutMs?: number;
}

/** Floor of the runner open budget: outlasts the serve-ready layer's worst case (#114). */
export const RUNNER_OPEN_FLOOR_MS = 240_000;
/** Cap of the runner open budget. */
export const RUNNER_OPEN_CAP_MS = 480_000;

/** A start still opening: cancellable, and bounded by the open budget. */
interface Opening {
  controller: AbortController;
  /** Resolves when the owning `start()` has settled (success, failure or cancellation). */
  done: Promise<void>;
  finish: () => void;
  /** Why it was cancelled, reported with its exit event. */
  cancelReason?: "stopped" | "runner_exit";
  /** The open budget ran out (its abort is the timeout's, not a caller's cancel). */
  timedOut: boolean;
}

/** An opening start ended by its budget or by a cancel, before the adapter answered. */
class OpeningEnded extends Error {
  constructor(
    readonly kind: "timeout" | "cancelled",
    message: string,
  ) {
    super(message);
    this.name = "OpeningEnded";
  }
}

/** Idle before suspending when nothing says otherwise (#99): the Settings default's twin. */
const DEFAULT_IDLE_SUSPEND_MS = 15 * 60_000;
const DEFAULT_SUSPEND_EXEMPT_ROLES: readonly Role[] = ["orchestrator", "pm"];
const IDLE_SWEEP_MS = 30_000;
/** Provider events one session's pump handles before yielding to the rest of the event loop. */
const PUMP_YIELD_EVERY = 64;
/**
 * Bounds of the start steps around the open (#5): the open has its own watchdog, but shared
 * skills, closing a late session, the baseline checkpoint and the first message had none, so
 * a hung one could hold a start forever. Each stops being waited on; the work keeps running.
 */
const SHARED_SKILLS_BUDGET_MS = 30_000;
const CLOSE_BUDGET_MS = 10_000;
const CHECKPOINT_WAIT_MS = 60_000;
const SEND_BUDGET_MS = 120_000;
const TIMED_OUT = Symbol("timed-out");

/**
 * Owns live provider sessions on this runner and pumps their normalized events into the
 * journal (via `emit`). Sessions outlive server connections. Any number run concurrently.
 * When the cwd is a git work tree, the host writes turn checkpoints (§9): a baseline when
 * the session starts and one after every root-thread turn ends.
 */
export class SessionHost {
  private readonly sessions = new Map<string, Hosted>();
  /**
   * Sessions a `start` is opening, until they are hosted. This is not a queue: admission is
   * bounded in one place only, the server's per-runner start slots (#114 follow-up; the
   * runner boot queue that duplicated them is deleted). On the runner an opening start is
   * cancellable (stop/drain/closeAll) and time-bounded, so a hung open frees its start.
   */
  private readonly opening = new Map<string, Opening>();
  /** Another runner took this home over: its worktrees get no more checkpoints from here. */
  private checkpointsStopped = false;
  /** A memory reserve pushed by `runner.configure`, over the constructor's (#99). */
  private memoryReserveMiB: number | undefined;
  private sweeping: Promise<void> | undefined;
  private sweepTimer: NodeJS.Timeout | undefined;
  private readonly openFloorMs: number;
  private readonly openLatencies = new StartLatencyWindow();

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly emit: (event: RunnerEvent) => void,
    private readonly opts: SessionHostOptions = {},
  ) {
    const sweepMs = opts.idleSuspendSweepMs ?? IDLE_SWEEP_MS;
    if (sweepMs > 0) {
      this.sweepTimer = setInterval(() => {
        void this.suspendIdle().catch(() => undefined);
      }, sweepMs);
      this.sweepTimer.unref();
    }
    this.openFloorMs = opts.openTimeoutMs ?? RUNNER_OPEN_FLOOR_MS;
  }

  /** Stop the idle-suspension sweep (runner closing; tests). */
  stopIdleSweep(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  /** A free-memory reserve pushed by the server (#99); `undefined` keeps the constructor's. */
  setIdleSuspendMemoryReserveMiB(mib: number | undefined): void {
    if (mib !== undefined) this.memoryReserveMiB = mib;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  list(): RunnerSessionInfo[] {
    return [...this.sessions.entries()].map(([sessionId, h]) => ({
      sessionId,
      providerId: h.providerId,
      state: h.state,
      resumeToken: h.session.resumeToken() ?? null,
    }));
  }

  /** Working directories of the hosted sessions, by session id. */
  cwds(): Map<string, string> {
    return new Map([...this.sessions.entries()].map(([id, h]) => [id, h.cwd]));
  }

  /** Number of sessions with a running turn. */
  get running(): number {
    return [...this.sessions.values()].filter((h) => h.state === "running").length;
  }

  /**
   * Open a provider session and host it. A session that is hosted, or still being opened by
   * an earlier start, is refused with `session_exists`: a second open would run the
   * conversation twice (one of them with an MCP token the server has retired).
   */
  async start(cmd: RunnerCommandOf<"session.start">): Promise<{ resumeToken: string | null }> {
    if (this.sessions.has(cmd.sessionId) || this.opening.has(cmd.sessionId)) {
      throw new CommandError("session_exists", `Session ${cmd.sessionId} is already running`);
    }
    const adapter = this.registry.get(cmd.providerId);
    if (!adapter) {
      const available = this.registry.list().map((a) => a.id);
      throw new CommandError(
        "unknown_provider",
        `Provider ${cmd.providerId} is not available on this runner` +
          (available.length > 0 ? ` (available: ${available.join(", ")})` : ""),
      );
    }
    // A folder that isn't there (a host path sent to a sandbox, a removed worktree) is named as
    // such instead of failing later as a provider's `spawn ENOENT`.
    if (!existsSync(cmd.options.cwd)) throw cwdMissing(cmd.options.cwd);
    // Register as opening at once, so a racing second start is refused (`session_exists`)
    // and stop/drain/closeAll can cancel this one while it opens (#114).
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const opening: Opening = { controller: new AbortController(), done, finish, timedOut: false };
    this.opening.set(cmd.sessionId, opening);
    // The server's remaining budget (from its boot begin) normally governs; slightly less
    // of it here, so this runner's step/elapsed verdict lands before the server times out.
    const budgetMs =
      cmd.timeoutMs !== undefined
        ? Math.max(1_000, cmd.timeoutMs - 2_000)
        : adaptiveStartBudgetMs({
            floorMs: this.openFloorMs,
            capMs: RUNNER_OPEN_CAP_MS,
            measuredP95Ms: this.openLatencies.p95(),
            activeStarts: this.opening.size,
            cores: availableParallelism(),
          });
    const began = Date.now();
    const deadline = began + budgetMs;
    const remaining = () => Math.max(0, deadline - Date.now());
    let hosted: Hosted;
    try {
      this.emit({ kind: "session.process", sessionId: cmd.sessionId, state: "starting" });
      await this.bounded(
        this.deliverSharedSkills(cmd, adapter.capabilities()),
        Math.min(remaining(), SHARED_SKILLS_BUDGET_MS),
        "shared skills",
      );
      let opened: ProviderSession;
      try {
        const options = await this.bounded(
          this.sessionOptions(adapter, cmd),
          remaining(),
          "agent options",
        );
        if (!options) throw this.openingTimeout(began, budgetMs);
        opened = await this.openWithBudget(
          adapter,
          options,
          opening,
          Math.max(1_000, remaining()),
          began,
        );
      } catch (error) {
        if (error instanceof OpeningEnded && error.kind === "cancelled") {
          this.emit({
            kind: "session.process",
            sessionId: cmd.sessionId,
            state: "exited",
            exitCode: 0,
            reason: opening.cancelReason ?? "stopped",
          });
          throw new CommandError("cancelled", error.message);
        }
        const message = error instanceof Error ? error.message : String(error);
        // How the provider classified it (a CLI too old, not signed in): the server keeps new
        // work off the provider instead of trying it again.
        const kind = error instanceof ProviderSessionError ? error.kind : undefined;
        this.emit({
          kind: "session.process",
          sessionId: cmd.sessionId,
          state: "crashed",
          error: { code: "open_failed", message, ...(kind ? { kind } : {}) },
        });
        throw new CommandError("open_failed", `Could not open the session: ${message}`);
      }
      if (opening.controller.signal.aborted) {
        // Cancelled in the instant the open answered: close it instead of hosting a
        // session its caller already stopped.
        await this.bounded(
          opened.close().catch(() => undefined),
          CLOSE_BUDGET_MS,
          "closing",
        );
        this.emit({
          kind: "session.process",
          sessionId: cmd.sessionId,
          state: "exited",
          exitCode: 0,
          reason: opening.cancelReason ?? "stopped",
        });
        throw new CommandError(
          "cancelled",
          `Opening ${cmd.sessionId} cancelled (${startTimeoutDetail({ step: "opening", elapsedMs: Date.now() - began, budgetMs, attempt: 1, maxAttempts: 1 })})`,
        );
      }
      this.openLatencies.push(Date.now() - began);
      const checkpoints = cmd.checkpoints !== false && (await isWorkTree(cmd.options.cwd));
      let resolveDone: () => void = () => undefined;
      const done = new Promise<void>((resolve) => (resolveDone = resolve));
      hosted = {
        providerId: cmd.providerId,
        session: opened,
        state: "idle",
        rootThreadId: undefined,
        cwd: cmd.options.cwd,
        checkpoints,
        checkpointChain: Promise.resolve(),
        drainInterrupted: false,
        turnCutOff: false,
        ...(cmd.input?.goalRound !== undefined ? { goalPending: true } : {}),
        suspended: false,
        lastActivityAt: this.now(),
        idleSuspendMs: this.idleSuspendMsFor(cmd.options),
        done,
        resolveDone,
      };
      if (opening.controller.signal.aborted) {
        await this.bounded(
          opened.close().catch(() => undefined),
          CLOSE_BUDGET_MS,
          "closing",
        );
        this.emit({
          kind: "session.process",
          sessionId: cmd.sessionId,
          state: "exited",
          exitCode: 0,
          reason: opening.cancelReason ?? "stopped",
        });
        throw new CommandError(
          "cancelled",
          `Opening ${cmd.sessionId} cancelled (${startTimeoutDetail({ step: "opening", elapsedMs: Date.now() - began, budgetMs, attempt: 1, maxAttempts: 1 })})`,
        );
      }
      this.sessions.set(cmd.sessionId, hosted);
    } finally {
      this.opening.delete(cmd.sessionId);
      opening.finish();
    }
    const { session, checkpoints } = hosted;
    if (checkpoints) this.checkpoint(cmd.sessionId, hosted, undefined, true);
    this.emit({ kind: "session.process", sessionId: cmd.sessionId, state: "ready" });
    void this.pump(cmd.sessionId, hosted);
    if (cmd.input) {
      // The baseline must capture the tree before the first turn touches it. A slow git
      // never holds the start: the turn goes without it after its budget (the checkpoint
      // keeps running and is written when it can).
      await this.bounded(hosted.checkpointChain, CHECKPOINT_WAIT_MS, "the baseline checkpoint");
      await this.bounded(session.send(cmd.input), SEND_BUDGET_MS, "the first message");
    }
    return { resumeToken: session.resumeToken() ?? null };
  }

  /**
   * `work`, but the start stops waiting after `ms`: the work itself keeps running. Used for
   * the steps around the open, which have no deadline of their own, so a hung one can never
   * hold the start forever (#5).
   */
  private async bounded<T>(work: Promise<T>, ms: number, what: string): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), Math.max(1, ms));
      timer.unref?.();
    });
    try {
      const result = await Promise.race([work, timeout]);
      if (result === TIMED_OUT) {
        this.opts.log?.(
          `session start: ${what} did not answer within ${Math.max(1, ms)} ms; continuing`,
        );
        return undefined;
      }
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  /** A start that ran out of its budget before the provider was opened. */
  private openingTimeout(began: number, budgetMs: number): OpeningEnded {
    return new OpeningEnded(
      "timeout",
      `${startTimeoutDetail({ step: "opening", elapsedMs: Date.now() - began, budgetMs, attempt: 1, maxAttempts: 1 })}; retry the start — it resumes the same session`,
    );
  }

  /**
   * Options for opening a session: the server's (with `CI=true`, see `agentSessionOptions`),
   * with injected stdio MCP servers handed to the lazy host when the provider declares
   * `mcpLazyStart` (#92): the provider then sees HTTP endpoints and no server process runs
   * until a tool is actually called. HTTP servers (CodeDen's own) pass through untouched.
   */
  private async sessionOptions(
    adapter: ProviderAdapter,
    cmd: RunnerCommandOf<"session.start">,
  ): Promise<SessionOptions> {
    const options = agentSessionOptions(cmd.options);
    const lazy = this.opts.lazyMcp;
    if (!lazy || !adapter.capabilities().mcpLazyStart) return options;
    if (!options.mcpServers.some((s) => s.transport === "stdio")) return options;
    const host = await lazy.load();
    const budget = adapter.capabilities().mcpOutputBudget ? undefined : Number.POSITIVE_INFINITY;
    const base = lazy.baseUrl();
    const mcpServers = options.mcpServers.map((server): McpServerConfig => {
      if (server.transport === "http") return server;
      const token = host.register(
        options.sessionId,
        {
          name: server.name,
          command: server.command,
          args: server.args,
          env: server.env ?? {},
          cwd: options.cwd,
          artifactsDir: options.artifactsDir,
        },
        budget,
      );
      return {
        transport: "http",
        name: server.name,
        url: `${base}/${options.sessionId}/${encodeURIComponent(server.name)}`,
        headers: { Authorization: `Bearer ${token}` },
      };
    });
    return { ...options, mcpServers };
  }

  /**
   * Write the session's shared skills (its project groups', #199) into the workspace before
   * the provider reads its skills; a provider without skill folders gets none. A failure is
   * logged and the session opens without them: shared skills never keep a session from starting.
   */
  private async deliverSharedSkills(
    cmd: RunnerCommandOf<"session.start">,
    capabilities: ProviderCapabilities,
  ): Promise<void> {
    const skills = cmd.options.sharedSkills;
    if (!skills) return;
    const dirs = capabilities.skills ? (capabilities.skillDirs ?? []) : [];
    try {
      const done = await syncSharedSkills(cmd.options.cwd, dirs, skills);
      const parts = [
        done.written.length > 0 && `written [${done.written.join(", ")}]`,
        done.skipped.length > 0 && `project's own kept [${done.skipped.join(", ")}]`,
        done.removed.length > 0 && `removed [${done.removed.join(", ")}]`,
        done.blocked.length > 0 && `left alone (links) [${done.blocked.join(", ")}]`,
      ].filter(Boolean);
      if (parts.length > 0) {
        this.opts.log?.(`session ${cmd.sessionId}: shared skills ${parts.join(", ")}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.opts.log?.(`session ${cmd.sessionId}: could not write shared skills: ${message}`);
    }
  }

  /** Its suspend threshold: the start options' own, else the host default unless its role is exempt. */
  private idleSuspendMsFor(options: RunnerCommandOf<"session.start">["options"]): number {
    if (options.idleSuspendMs !== undefined) return options.idleSuspendMs;
    const exempt = this.opts.idleSuspendExemptRoles ?? DEFAULT_SUSPEND_EXEMPT_ROLES;
    if (exempt.includes(options.role)) return 0;
    return this.opts.idleSuspendMs ?? DEFAULT_IDLE_SUSPEND_MS;
  }

  private touch(hosted: Hosted): void {
    hosted.lastActivityAt = this.now();
  }

  /**
   * `openSession` under its budget: the watchdog ends the race at the deadline or on
   * cancel even when the adapter ignores the signal, and a session that opens after
   * either is closed instead of hosted. Adapters that honour the signal (OpenCode's
   * serve-ready wait) stop their start-up at once.
   */
  private async openWithBudget(
    adapter: ProviderAdapter,
    options: SessionOptions,
    opening: Opening,
    budgetMs: number,
    began: number,
  ): Promise<ProviderSession> {
    const detail = () =>
      startTimeoutDetail({
        step: "opening",
        elapsedMs: Date.now() - began,
        budgetMs,
        attempt: 1,
        maxAttempts: 1,
      });
    const sessionPromise = adapter.openSession(options, {
      signal: opening.controller.signal,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watchdog = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        opening.timedOut = true;
        opening.controller.abort();
        reject(
          new OpeningEnded("timeout", `${detail()}; retry the start — it resumes the same session`),
        );
      }, budgetMs);
      opening.controller.signal.addEventListener(
        "abort",
        () => {
          if (!opening.timedOut)
            reject(
              new OpeningEnded("cancelled", `${detail()}; retry by starting the session again`),
            );
        },
        { once: true },
      );
    });
    try {
      return await Promise.race([sessionPromise, watchdog]);
    } catch (error) {
      sessionPromise.then(
        (late) => {
          void late.close().catch(() => undefined);
        },
        () => undefined,
      );
      // The abort itself is the verdict: an adapter rejecting because its start-up was
      // aborted reports through the same timeout/cancelled path, with its detail.
      if (opening.controller.signal.aborted) {
        throw opening.timedOut
          ? new OpeningEnded(
              "timeout",
              `${detail()}; retry the start — it resumes the same session`,
            )
          : new OpeningEnded("cancelled", `${detail()}; retry by starting the session again`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Cancel every start still opening; each settles promptly (its watchdog ends the race). */
  private async cancelOpening(reason: "stopped" | "runner_exit"): Promise<void> {
    const openings = [...this.opening.values()];
    for (const o of openings) {
      o.cancelReason ??= reason;
      o.controller.abort();
    }
    await Promise.all(openings.map((o) => o.done));
  }

  /**
   * Start a turn. The checkpoint chain ahead of it can be long under load, and that wait is
   * not the send's time: `onDequeued` reports the step beginning once the chain is done, so
   * the server's deadline for the send starts there (#280).
   */
  async send(
    cmd: RunnerCommandOf<"session.send">,
    onDequeued?: (step: string, waitedMs: number) => void,
  ): Promise<void> {
    const hosted = this.get(cmd.sessionId);
    // A send reopens a suspended process through the provider's resume path (#99).
    hosted.suspended = false;
    this.touch(hosted);
    const waitBegan = this.now();
    await hosted.checkpointChain;
    onDequeued?.("send", this.now() - waitBegan);
    // A message's turn is work, never a compaction; a goal continue turn is a goal turn.
    const compactPending = hosted.compactPending;
    const goalPending = hosted.goalPending;
    hosted.compactPending = false;
    hosted.goalPending = cmd.input.goalRound !== undefined;
    try {
      await hosted.session.send(cmd.input);
    } catch (error) {
      // The server queues the message behind the running turn instead of failing the session.
      if (error instanceof ProviderSessionError && error.code === "turn_running") {
        hosted.compactPending = compactPending;
        hosted.goalPending = goalPending;
        throw new CommandError("turn_running", error.message);
      }
      throw error;
    }
  }

  async steer(cmd: RunnerCommandOf<"session.steer">): Promise<void> {
    const hosted = this.get(cmd.sessionId);
    this.touch(hosted);
    const { session } = hosted;
    if (!session.steer) throw new CommandError("unsupported", "This provider cannot steer turns");
    // A compaction has no conversation turn to fold a message into (Codex refuses outright).
    if (hosted.compactPending || hosted.compactTurnId) {
      throw new CommandError("compacting", COMPACTING);
    }
    try {
      await session.steer(cmd.input);
    } catch (error) {
      // The turn is over (or the provider ended it): the server sends the message as the next one.
      if (error instanceof ProviderSessionError && error.code === "no_turn") {
        throw new CommandError("no_turn", error.message);
      }
      throw error;
    }
  }

  async interrupt(sessionId: string): Promise<void> {
    const hosted = this.get(sessionId);
    this.touch(hosted);
    await hosted.session.interrupt();
  }

  /**
   * Compact the conversation now, as a turn of its own (`capabilities.compact`). The turn it
   * starts goes out marked `kind: "compact"`, whichever provider runs it.
   */
  async compact(sessionId: string, focus?: string): Promise<void> {
    const hosted = this.get(sessionId);
    // Closing for a rewind: report it as not hosted, so the server resumes the rewound copy
    // and compacts that instead of racing the closing provider process.
    if (hosted.state === "closing") {
      throw new CommandError("unknown_session", `Session ${sessionId} is closing`);
    }
    if (!hosted.session.compact) {
      throw new CommandError("unsupported", "This provider cannot compact a conversation");
    }
    // A guided summary's focus reaches only a provider that accepts one; elsewhere the
    // compaction is the whole conversation (the server labels it so).
    const focused = focus && this.registry.get(hosted.providerId)?.capabilities().compactFocus;
    await hosted.checkpointChain;
    this.touch(hosted);
    hosted.compactPending = true;
    try {
      await hosted.session.compact(focused ? { focus } : undefined);
    } catch (error) {
      // As for a message: the server tells the user a turn is running. Refused before it
      // started, so the next turn isn't the compaction.
      if (error instanceof ProviderSessionError && error.code === "turn_running") {
        hosted.compactPending = false;
        throw new CommandError("turn_running", error.message);
      }
      // After any other failure the provider may have started (and ended) its turn already:
      // once the pump has seen what it emitted, that turn has taken the mark. No compaction is
      // coming, so a turn the provider starts on its own later is work, and can be steered.
      await pumped();
      hosted.compactPending = false;
      throw error;
    }
  }

  /**
   * Model/effort for the next turn, the autonomy level and plan mode, when the provider can
   * change them live. Checks every requested setting before applying any.
   */
  async configure(cmd: RunnerCommandOf<"session.configure">): Promise<void> {
    const hosted = this.get(cmd.sessionId);
    this.touch(hosted);
    const { session } = hosted;
    const change: {
      model?: string | null;
      effort?: typeof cmd.effort;
      speed?: typeof cmd.speed;
      modelMayTrain?: boolean;
    } = {};
    if (cmd.model !== undefined) change.model = cmd.model;
    if (cmd.effort !== undefined) change.effort = cmd.effort;
    if (cmd.speed !== undefined) change.speed = cmd.speed;
    if (cmd.modelMayTrain !== undefined) change.modelMayTrain = cmd.modelMayTrain;
    const turnSettings = Object.keys(change).length > 0;
    if (turnSettings && !session.configure) {
      throw new CommandError("unsupported", "This provider cannot change turn settings live");
    }
    if (cmd.autonomy !== undefined && !session.setAutonomy) {
      throw new CommandError("unsupported", "This provider cannot change autonomy live");
    }
    if (cmd.planMode !== undefined && !session.setPlanMode) {
      throw new CommandError("unsupported", "This provider has no plan mode");
    }
    if (turnSettings) await session.configure?.(change);
    if (cmd.autonomy !== undefined) await session.setAutonomy?.(cmd.autonomy);
    if (cmd.planMode !== undefined) await session.setPlanMode?.(cmd.planMode);
  }

  async respond(cmd: RunnerCommandOf<"session.respond">): Promise<void> {
    this.touch(this.get(cmd.sessionId));
    try {
      await this.get(cmd.sessionId).session.respond(cmd.requestId, cmd.response);
    } catch (error) {
      // An answer the asker can't take (a form's "five" for a number): the request stays open
      // and the message says what fits.
      if (error instanceof ProviderSessionError && error.code === "invalid_answer") {
        throw new CommandError("invalid_answer", error.message);
      }
      throw error;
    }
  }

  /**
   * Close the hosted session for an in-place rewind: the server has stored a rewound copy's
   * resume token, so the next send resumes that copy (`session.send` then finds nothing hosted
   * and the server reopens it). The exit goes out as `rewound`, leaving the CodeDen session's
   * status alone, unlike a stop.
   */
  async rewind(sessionId: string): Promise<void> {
    const hosted = this.get(sessionId);
    if (hosted.state === "running") {
      throw new CommandError("turn_running", "A turn is running on this session");
    }
    hosted.closeReason = "rewound";
    hosted.state = "closing";
    await hosted.session.close();
    await hosted.checkpointChain;
    // Wait until the pump has taken the session out of the host map: the server may compact
    // (resume the rewound copy) as soon as this command answers.
    await Promise.race([hosted.done, sleep(10_000)]);
  }

  async stop(sessionId: string, reason: "stopped" | "runner_exit" = "stopped"): Promise<void> {
    const hosted = this.sessions.get(sessionId);
    if (!hosted) {
      // Still opening: cancel it instead of answering unknown and letting it host (#114).
      const opening = this.opening.get(sessionId);
      if (!opening)
        throw new CommandError("unknown_session", `Session ${sessionId} is not running`);
      opening.cancelReason ??= reason;
      opening.controller.abort();
      await opening.done;
      return;
    }
    if (hosted.state === "running" && reason === "runner_exit") hosted.turnCutOff = true;
    hosted.closeReason ??= reason;
    hosted.state = "closing";
    try {
      await hosted.session.close();
    } finally {
      // The session's lazy MCP servers end with it (#92) even when close() fails: a host never
      // loaded has nothing to stop, and no started server is left behind either way.
      const lazy = this.opts.lazyMcp?.peek();
      if (lazy) await lazy.release(sessionId).catch(() => undefined);
    }
    await hosted.checkpointChain;
  }

  /**
   * Write no more checkpoints, including any still queued (#615): another runner took this home
   * over and may run the same sessions in the same worktrees, so their checkpoint refs are its.
   */
  stopCheckpoints(): void {
    this.checkpointsStopped = true;
  }

  async closeAll(): Promise<void> {
    await this.cancelOpening("runner_exit");
    await Promise.all(
      [...this.sessions.keys()].map((id) => this.stop(id, "runner_exit").catch(() => undefined)),
    );
  }

  /**
   * Let running turns finish (up to `timeoutMs`), interrupt whatever is still running,
   * and wait for pending checkpoints. Sessions stay open (resumable) until `closeAll`.
   */
  async drain(timeoutMs: number): Promise<void> {
    // A start still opening is cancelled, not drained around (#114).
    await this.cancelOpening("runner_exit");
    const deadline = Date.now() + timeoutMs;
    while (this.running > 0 && Date.now() < deadline) await sleep(100);
    const stuck = [...this.sessions.values()].filter((h) => h.state === "running");
    for (const h of stuck) h.drainInterrupted = true;
    await Promise.all(stuck.map((h) => h.session.interrupt().catch(() => undefined)));
    const settle = Date.now() + 5_000;
    while (this.running > 0 && Date.now() < settle) await sleep(50);
    await Promise.all([...this.sessions.values()].map((h) => h.checkpointChain));
  }

  /**
   * Wait until every pending checkpoint of a session has been written, including any queued
   * while waiting (tests, drain, `checkpoint.list` with `settled`). A session this runner
   * doesn't host has none pending.
   */
  async settled(sessionId: string): Promise<void> {
    for (;;) {
      const chain = this.sessions.get(sessionId)?.checkpointChain;
      if (!chain) return;
      await chain;
      if (this.sessions.get(sessionId)?.checkpointChain === chain) return;
    }
  }

  /**
   * Suspend every idle session past its threshold (#99), and — while this machine's free
   * memory is under the reserve — idle ones longest-first ahead of their threshold. A session
   * suspends only when its provider reports it resumable, can suspend, and says it is not busy
   * (no turn, open approval or question, running subagent or background work); a refusal leaves
   * it hosted and the next sweep asks again. Concurrent sweeps share one run.
   */
  async suspendIdle(at: number = this.now()): Promise<void> {
    this.sweeping ??= this.sweep(at).finally(() => {
      this.sweeping = undefined;
    });
    return this.sweeping;
  }

  private async sweep(at: number): Promise<void> {
    const eligible = [...this.sessions.entries()]
      .map(([sessionId, hosted]) => ({ sessionId, hosted }))
      .filter(({ sessionId, hosted }) => this.suspendable(sessionId, hosted))
      .sort((a, b) => a.hosted.lastActivityAt - b.hosted.lastActivityAt);
    for (const { hosted } of eligible) {
      if (hosted.idleSuspendMs > 0 && at - hosted.lastActivityAt >= hosted.idleSuspendMs) {
        await this.trySuspend(hosted);
      }
    }
    const reserveMiB = this.memoryReserveMiBValue();
    if (!reserveMiB) return;
    const reserveBytes = reserveMiB * 1024 * 1024;
    const free = this.opts.freeMemoryBytes ?? freemem;
    for (const { hosted } of eligible) {
      if (hosted.suspended || hosted.idleSuspendMs <= 0) continue;
      if (free() >= reserveBytes) break;
      await this.trySuspend(hosted);
    }
  }

  /** Whether the runner may ask this session to suspend (its provider still gets the last word). */
  private suspendable(sessionId: string, hosted: Hosted): boolean {
    if (hosted.suspended || hosted.state !== "idle") return false;
    if (hosted.compactPending || hosted.compactTurnId) return false;
    if (this.opts.backgroundBusy?.(sessionId)) return false;
    const adapter = this.registry.get(hosted.providerId);
    if (!adapter?.capabilities().resumable) return false;
    return typeof hosted.session.suspend === "function";
  }

  private async trySuspend(hosted: Hosted): Promise<boolean> {
    try {
      await hosted.session.suspend?.();
    } catch (error) {
      // Busy is the provider's everyday refusal; anything else is worth one log line a sweep.
      if (!(error instanceof ProviderSessionError && error.code === "busy")) {
        this.opts.log?.(`suspend failed for a session: ${(error as Error).message}`);
      }
      return false;
    }
    hosted.suspended = true;
    if (hosted.state === "idle") hosted.state = "suspended";
    if (this.sessionsHas(hosted)) hosted.lastActivityAt = this.now();
    return true;
  }

  /** Whether this exact hosted entry is still the runner's (it didn't end while suspending). */
  private sessionsHas(hosted: Hosted): boolean {
    for (const current of this.sessions.values()) if (current === hosted) return true;
    return false;
  }

  private memoryReserveMiBValue(): number | undefined {
    if (this.memoryReserveMiB !== undefined) return this.memoryReserveMiB;
    const reserve = this.opts.idleSuspendMemoryReserveMiB;
    return typeof reserve === "function" ? reserve() : reserve;
  }

  private get(sessionId: string): Hosted {
    const hosted = this.sessions.get(sessionId);
    if (!hosted) throw new CommandError("unknown_session", `Session ${sessionId} is not running`);
    return hosted;
  }

  /**
   * Queue a checkpoint. The baseline (index 0) is only written when the session has none
   * yet, so a resumed session continues its numbering.
   */
  private checkpoint(sessionId: string, hosted: Hosted, turnId?: string, baseline = false): void {
    hosted.checkpointChain = hosted.checkpointChain.then(async () => {
      if (this.checkpointsStopped) return;
      try {
        const index = await nextCheckpointIndex(hosted.cwd, sessionId);
        if (baseline && index > 0) return;
        const cp = await createCheckpoint(hosted.cwd, sessionId, index, turnId);
        this.emit({
          kind: "checkpoint.created",
          sessionId,
          index: cp.index,
          ref: cp.ref,
          commit: cp.commit,
          ...(turnId ? { turnId } : {}),
        });
      } catch (error) {
        this.opts.log?.(`checkpoint failed for ${sessionId}: ${(error as Error).message}`);
      }
    });
  }

  private async pump(sessionId: string, hosted: Hosted): Promise<void> {
    try {
      let handled = 0;
      for await (const raw of hosted.session.events) {
        const event = this.rewrite(hosted, raw);
        // Track first: a turn's end queues its checkpoint before the server hears the turn
        // ended, so anything it asks after that (`settled`) waits for that checkpoint.
        this.track(sessionId, hosted, event);
        this.emit({ kind: "agent", sessionId, event });
        // A provider that buffered a burst would otherwise keep the loop in microtasks,
        // starving timers, sockets and commands until it drains (#599).
        if (++handled % PUMP_YIELD_EVERY === 0) await pumped();
      }
      await hosted.checkpointChain;
      this.emit({
        kind: "session.process",
        sessionId,
        state: "exited",
        exitCode: 0,
        reason: hosted.closeReason ?? "ended",
        ...(hosted.closeReason === "runner_exit"
          ? { interruptedTurn: hosted.turnCutOff || hosted.drainInterrupted }
          : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emit({
        kind: "session.process",
        sessionId,
        state: "crashed",
        error: { code: "provider_crashed", message },
      });
    } finally {
      this.sessions.delete(sessionId);
      hosted.resolveDone();
    }
  }

  /**
   * A drain-interrupted root turn is reported as cut off by a runner restart, and the root turn
   * a compaction starts is marked as one.
   */
  private rewrite(hosted: Hosted, event: AgentEvent): AgentEvent {
    if (
      hosted.compactPending &&
      event.type === "turn.started" &&
      event.threadId === hosted.rootThreadId
    ) {
      hosted.compactPending = false;
      hosted.compactTurnId = event.turnId;
      return { ...event, kind: "compact" };
    }
    if (
      hosted.goalPending &&
      event.type === "turn.started" &&
      event.threadId === hosted.rootThreadId
    ) {
      hosted.goalPending = false;
      return { ...event, kind: "goal" };
    }
    if (
      hosted.drainInterrupted &&
      event.type === "turn.interrupted" &&
      event.threadId === hosted.rootThreadId
    ) {
      return { ...event, reason: "runner_restart" };
    }
    return event;
  }

  private track(sessionId: string, hosted: Hosted, event: AgentEvent): void {
    if (event.type === "thread.started" && !event.thread.parentThreadId) {
      hosted.rootThreadId = event.thread.id;
    }
    const onRoot = "threadId" in event && event.threadId === hosted.rootThreadId;
    if (!onRoot) return;
    if (event.type === "turn.started" && hosted.state !== "closing") {
      hosted.state = "running";
      hosted.suspended = false;
      this.touch(hosted);
    }
    if (
      event.type === "turn.completed" ||
      event.type === "turn.failed" ||
      event.type === "turn.interrupted"
    ) {
      if (hosted.state !== "closing") hosted.state = "idle";
      // A turn ran, so its process was up: any suspended flag from a racing sweep is stale.
      hosted.suspended = false;
      this.touch(hosted);
      if (hosted.compactTurnId === event.turnId) hosted.compactTurnId = undefined;
      if (hosted.checkpoints) this.checkpoint(sessionId, hosted, event.turnId);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Resolves once the pending microtasks have run, so a session's pump has handled every event
 * its provider had already emitted (the pump's loop never waits on anything else).
 */
function pumped(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}
