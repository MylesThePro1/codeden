import { setTimeout as delay } from "node:timers/promises";
import { type AgentEvent, OUTSIDE_SEARCH_NOTICE } from "@codeden/contracts";
import { AgentProcesses, type ProviderSession } from "@codeden/providers";
import { CommandError } from "./errors";
import { endAgent, GRACE_MS } from "./process/agent-process";
import { AgentTree, CLEAR, type Remains } from "./process/agent-tree";
import type { Scope, ToolServer } from "./process/belongs";
import { endOwn, type Round } from "./process/end";
import type { ProcessRow } from "./process/inside";
import { createJob, type Job, usageOf } from "./process/job";
import { isRunaway, outsideSearch } from "./process/runaways";
import { processTable } from "./process/table";
import { killProcess } from "./process/tree";

export const notRunning = (sessionId: string) =>
  new CommandError("unknown_session", `Session ${sessionId} is not running`);
const stillRunning = (sessionId: string) =>
  new CommandError("still_running", `The agent of session ${sessionId} still runs`);

/** How long looking again for what a stopped agent left may take. */
const AGAIN_MS = 10_000;
/**
 * An agent that runs only during a turn (DeepAI Code) may leave a build going for its next one. After
 * this long without one, what it left is nobody's.
 */
const LEFT_MS = 10 * 60_000;
/** Idle build daemons are checked by the runner's two-minute sweep after this much quiet. */
const BUILD_DAEMON_IDLE_MS = 5 * 60_000;
/** Orphaned worktree programs need to be seen before their parent exits. */
const TREE_LOOK_MS = 15_000;
const FIRST_TREE_LOOK_MS = 250;

interface SessionAgentOptions {
  log?: ((message: string) => void) | undefined;
  /** How long an agent gets to end by itself (tests); default `GRACE_MS`. */
  graceMs?: number | undefined;
  /** What ends with this agent (`belongs.ts`), decided once it is gone. */
  scope: () => Scope;
  /** It has a worktree of its own, so what it started is looked at before it ends. */
  isInWorktree: boolean;
  /** The MCP servers it is told to start for its session. */
  servers: readonly ToolServer[];
  /** Called whenever a process of it starts or ends. */
  changed: () => void;
  /** Never ended, with all they started: other sessions' agents and the person's terminals. */
  spared: () => Iterable<number>;
  /** CodeDen's server. */
  server?: (() => number | undefined) | undefined;
  /** Stop this agent's idle, attributable build daemons (only in its own worktree). */
  stopIdleBuildDaemons?: (owned: ReadonlyMap<number, number>) => Promise<void>;
  /** Process-table rounds (tests). */
  round?: Round;
  /** The system process table, for command lines (tests). */
  table?: (() => Promise<ProcessRow[]>) | undefined;
  /** Tell the agent about something the runner did to it (#638). */
  note?: ((note: { code: string; level: "info" | "warning"; text: string }) => void) | undefined;
}

/**
 * One session's agent on this runner, known from before its process is started until the system
 * says that it is gone, whatever becomes of the session meanwhile: still opening, open, or closed
 * with an agent that goes on. All who stop it share one stop.
 */
export class SessionAgent {
  readonly processes: AgentProcesses;
  /** The commands it runs right now, by item, and the turns, by thread: as far as it has said. */
  private readonly commands = new Map<string, { text: string; threadId: string }>();
  private readonly turns = new Set<string>();
  /** What it was running when its turn was last interrupted. */
  private interrupted: string[] = [];
  /** Resolves the wait for all of them to be over. */
  private quiet = () => {};
  private readonly tree: AgentTree;
  private readonly job: Job | null = createJob();
  private treeTimer: NodeJS.Timeout | undefined;
  private lookTimer: NodeJS.Timeout | undefined;
  private quietSinceAt: number | undefined = Date.now();
  private session: ProviderSession | undefined;
  /** Whether it has a worktree of its own. */
  readonly isInWorktree: boolean;
  /** It was told to stop, so a session that is still being opened is closed as soon as it is. */
  isUnwanted = false;
  private ending: Promise<Remains> | undefined;
  /** Ends the wait for the agent to end by itself. */
  private hurry = () => {};
  private readonly hurried = new Promise<void>((resolve) => {
    this.hurry = resolve;
  });
  private settle = () => {};
  /** Resolves once the session is open, or couldn't be opened. */
  private readonly settled = new Promise<void>((resolve) => {
    this.settle = resolve;
  });

  constructor(
    readonly sessionId: string,
    readonly cwd: string,
    private readonly opts: SessionAgentOptions,
  ) {
    const { log, servers, spared, server, isInWorktree } = opts;
    this.isInWorktree = isInWorktree;
    const { job } = this;
    this.processes = new AgentProcesses(
      () => {
        opts.changed();
        if (this.processes.running().length > 0) {
          this.scheduleLook();
          this.startTreeSweep();
        } else this.stopTreeSweep();
      },
      (pid) => job?.add(pid),
    );
    this.tree = new AgentTree(() => this.processes.all(), {
      ...{ dir: cwd, log, servers, spared, server },
      ...(job ? { members: () => job.pids() } : {}),
      ...(opts.round ? { round: opts.round } : {}),
    });
  }

  /** The session is open, or (without one) never will be. */
  opened(session?: ProviderSession): void {
    this.session = session;
    this.settle();
  }

  /** Follows which turns and commands are running, from its events. */
  heard(event: AgentEvent): void {
    const { commands, turns } = this;
    switch (event.type) {
      case "item.started":
      case "item.updated":
      case "item.completed": {
        const { item, threadId } = event;
        if (item.kind === "tool_call" && item.toolKind === "command") {
          if (event.type !== "item.completed" && item.status === "in_progress") {
            if (!commands.has(item.id)) this.interrupted = [];
            commands.set(item.id, { text: item.command, threadId });
          } else commands.delete(item.id);
        }
        break;
      }
      case "turn.started":
        turns.add(event.threadId);
        break;
      case "turn.completed":
      case "turn.failed":
      case "turn.interrupted":
        if (event.type === "turn.completed") this.interrupted = [];
        turns.delete(event.threadId);
        for (const [id, { threadId }] of commands)
          if (threadId === event.threadId) commands.delete(id);
    }
    if (this.isQuiet) {
      this.quietSinceAt ??= Date.now();
      this.quiet();
    } else this.quietSinceAt = undefined;
  }

  private get isQuiet(): boolean {
    return this.turns.size === 0 && this.commands.size === 0;
  }

  private running(): string[] {
    return [...this.commands.values()].map(({ text }) => text);
  }

  /** Interrupts the turn, the provider's own way. */
  async interrupt(): Promise<void> {
    if (this.commands.size > 0) this.interrupted = this.running();
    await this.session?.interrupt();
  }

  /** Interrupts what runs and resolves once the agent has said that all of it is over. */
  private async interruptAll(): Promise<void> {
    if (this.isQuiet || !this.session) return;
    const over = new Promise<void>((resolve) => {
      this.quiet = resolve;
    });
    // What it answers doesn't matter, only what it says about the turn.
    this.interrupt().catch(() => undefined);
    await over;
  }

  /**
   * Resolves once the agent is gone, with what it left that should have ended too, and refuses with
   * `still_running` when the agent isn't gone; asking again tries again. It gets a moment to end by
   * itself, and is ended after that; `force` skips the moment, also for a stop under way.
   */
  async stop({ force = false }: { force?: boolean } = {}): Promise<Remains> {
    this.isUnwanted = true;
    if (force) this.hurry();
    this.stopTreeSweep();
    this.ending ??= this.end().finally(() => {
      this.ending = undefined;
    });
    const remains = await this.ending;
    if (remains.agent) {
      this.startTreeSweep();
      throw stillRunning(this.sessionId);
    }
    return remains;
  }

  /** Looks again for what it started, now that it is gone, and ends what the scope says. */
  endRest(): Promise<Remains> {
    return this.tree.end(this.opts.scope(), AGAIN_MS);
  }

  /** Captures the agent's process tree before it can exit and orphan its children. */
  async look(): Promise<void> {
    if (this.shouldLook() && this.processes.running().length > 0) await this.tree.look();
  }

  /** Build daemons still attributed to this agent after its other work has been stopped. */
  get ownedBuildDaemons(): ReadonlyMap<number, number> {
    return this.tree.ownedBuildDaemons;
  }

  /**
   * Ends what clearly ran away under the agent, searches whose root is outside its workspace
   * (#638, telling it so), what it left long ago and idle build daemons.
   */
  async tidy(now = Date.now(), sharedTable?: () => Promise<ProcessRow[]>): Promise<void> {
    if (this.ending) return;
    const all = this.processes.all();
    const running = this.processes.running().map((own) => own.pid);
    if (running.length > 0) await this.look();
    const lastEnd = Math.max(0, ...all.map((own) => own.endedAt ?? 0));
    if (all.length > 0 && running.length === 0 && now - lastEnd > LEFT_MS) await this.endRest();
    if (
      this.isQuiet &&
      this.opts.scope() === "worktree" &&
      this.quietSinceAt !== undefined &&
      now - this.quietSinceAt >= BUILD_DAEMON_IDLE_MS
    ) {
      const daemons = this.tree.ownedBuildDaemons;
      if (daemons.size > 0) await this.opts.stopIdleBuildDaemons?.(daemons);
    }
    if (!this.job) return;
    const own = new Set(running.flatMap((pid) => usageOf(pid)?.name ?? []));
    let rows: ProcessRow[];
    try {
      rows = await (sharedTable ?? this.opts.table ?? processTable)();
    } catch {
      rows = [];
    }
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    for (const pid of this.job.pids()) {
      const usage = usageOf(pid);
      if (!usage) continue;
      const row = byPid.get(pid);
      // Never reports the command line: it can hold secrets (see `processTable`).
      const outside = outsideSearch(usage, row?.commandLine, row?.cwd ?? this.cwd, this.cwd, now);
      if (outside) {
        this.opts.log?.(
          `${this.sessionId}: ended ${usage.name} (${pid}), searching ${outside.root} outside the workspace for ${outside.minutes} min`,
        );
        this.opts.note?.({
          code: OUTSIDE_SEARCH_NOTICE,
          level: "warning",
          text: `Stopped a long-running search with \`${usage.name}\` (pid ${pid}, ${outside.minutes} min): its starting path is outside your workspace (\`${outside.root.replaceAll("`", "'")}\`). Keep searches inside your workspace; if you need something outside it, ask the user with \`ask_user\`.`,
        });
        killProcess(pid);
        continue;
      }
      if (!isRunaway(usage, own, now)) continue;
      const minutes = Math.round((now - usage.startedAt) / 60_000);
      this.opts.log?.(`${this.sessionId}: ended ${usage.name} (${pid}), stuck for ${minutes} min`);
      killProcess(pid);
    }
  }

  private shouldLook(): boolean {
    return this.isInWorktree || (this.opts.servers.length > 0 && process.platform !== "win32");
  }

  private scheduleLook(): void {
    if (!this.shouldLook() || this.processes.running().length === 0 || this.lookTimer) return;
    this.lookTimer = setTimeout(() => {
      this.lookTimer = undefined;
      if (this.processes.running().length > 0) void this.tree.look();
    }, FIRST_TREE_LOOK_MS);
    this.lookTimer.unref();
  }

  private startTreeSweep(): void {
    if (!this.shouldLook() || this.treeTimer) return;
    this.treeTimer = setInterval(() => {
      if (this.processes.running().length > 0) void this.tree.look();
    }, TREE_LOOK_MS);
    this.treeTimer.unref();
  }

  private stopTreeSweep(): void {
    if (this.treeTimer) clearInterval(this.treeTimer);
    if (this.lookTimer) clearTimeout(this.lookTimer);
    this.treeTimer = undefined;
    this.lookTimer = undefined;
  }

  private async end(): Promise<Remains> {
    const { processes, tree, hurried: hurry } = this;
    const { graceMs = GRACE_MS, scope, servers } = this.opts;
    const opened = this.settled.then(() => true);
    // Still opening: it has no work yet. One that takes too long has its agent ended, which also
    // ends the opening.
    if (!(await Promise.race([opened, hurry.then(() => false), delay(graceMs, false)]))) {
      await tree.look();
      await endOwn(processes.running().map((own) => own.pid));
      if (!(await Promise.race([opened, delay(GRACE_MS, false)])))
        return { ...CLEAR, agent: true, isUnsure: true };
    }
    return endAgent({
      ...{ processes, tree, hurry, graceMs, scope },
      // Windows tells whose an MCP server was also afterwards.
      isLooking: this.isInWorktree || (servers.length > 0 && process.platform !== "win32"),
      interrupt: () => this.interruptAll(),
      commands: () => this.running(),
      interrupted: () => this.interrupted,
      close: async () => this.session?.close(),
    });
  }
}
