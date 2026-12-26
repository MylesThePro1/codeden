import {
  type AgentEventOf,
  agentEventToNewEvent,
  HOOK_RUN_NOTICE,
  type HookEvent,
  type HookRunData,
  hookMatches,
  hookRunItemId,
  hookTimeoutMs,
  type Item,
  PRE_TOOL_HOOK_NOTICE,
  type Project,
  type ProjectHook,
  type RawEventEnvelope,
  type Session,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import { readProjectConfig, unreadableToolRules } from "../projects/project-config";
import type { RunnerPort } from "../runner-port";
import type { SessionRepo } from "./repo";

/** Added to a hook's own timeout before CodeDen stops waiting for the runner's answer. */
const RUNNER_MARGIN_MS = 60_000;

export interface HooksLoopDeps {
  store: EventStore;
  repo: SessionRepo;
  /** A session's project, for its `.codeden/project.json` hooks and `agentCiEnv`. */
  project: (projectId: string) => Project | undefined;
  /** The runner that hosts the session. */
  runnerOf: (sessionId: string) => RunnerPort;
  log?: (message: string) => void;
}

/**
 * Event-driven project hooks (§9.1): after a tool call (`post_tool`, filtered by its matcher)
 * and after a root turn (`turn_end`), the project's `.codeden/project.json` commands run in the
 * session's folder on its runner, one at a time per session, each shown as a card in the turn it
 * followed. `pre_tool` hooks run inside the runner, ahead of the call; this loop only says so
 * when the session's provider can't enforce them. `turn_start` is reserved.
 *
 * The project's own folder is read, never the session's worktree, so an agent can't add a hook
 * to the session it runs in. Hooks never run for read-only sessions (orchestrator, PM, a
 * `read_only` autonomy, plan mode), so a hook can't get more power than the session itself.
 * Hooks are not checks: they take no check slot, start no round and send nothing to the agent;
 * a failure is surfaced as a warning card only.
 */
export class HooksLoop {
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  /** One chain per session: hooks run in event order, never two at once. */
  private readonly chains = new Map<string, Promise<void>>();
  /** Counts runs for unique card ids (a hook may run many times in one turn). */
  private runNo = 0;
  /** Sessions already told that their provider can't enforce `pre_tool` hooks. */
  private readonly told = new Set<string>();

  constructor(private readonly deps: HooksLoopDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
  }

  /** Hooks waiting or running for the session now (tests, shutdown). */
  isRunning(sessionId: string): boolean {
    return this.chains.has(sessionId);
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (!e.sessionId) continue;
      const sessionId = e.sessionId;
      if (e.type === "agent.turn.started") {
        const event = e.payload as AgentEventOf<"turn.started">;
        this.enqueue(sessionId, async () => this.warnUnenforced(sessionId, event));
      } else if (e.type === "agent.item.completed") {
        const event = e.payload as AgentEventOf<"item.completed">;
        if (event.item.kind !== "tool_call") continue;
        const toolName = event.item.toolName;
        this.enqueue(sessionId, () => this.afterTool(sessionId, event, toolName));
      } else if (e.type === "agent.turn.completed") {
        const event = e.payload as AgentEventOf<"turn.completed">;
        this.enqueue(sessionId, () => this.afterTurn(sessionId, event));
      }
    }
  }

  /** Chain `task` after the session's previous hook work, dropping it once the session is done. */
  private enqueue(sessionId: string, task: () => Promise<void>): void {
    const previous = this.chains.get(sessionId) ?? Promise.resolve();
    const next = previous.then(task, task).catch((error: unknown) => {
      this.deps.log?.(`hooks for ${sessionId}: ${errorMessage(error)}`);
    });
    this.chains.set(sessionId, next);
    void next.finally(() => {
      if (this.chains.get(sessionId) === next) this.chains.delete(sessionId);
    });
  }

  private warnUnenforced(sessionId: string, event: AgentEventOf<"turn.started">): void {
    if (this.stopped || this.told.has(sessionId)) return;
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session || !hooksAllowed(session) || session.rootThreadId !== event.threadId) return;
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    const mayHaveRules =
      this.projectHooks(session).some((hook) => hook.event === "pre_tool") ||
      (project && unreadableToolRules(project.path) !== null);
    if (!mayHaveRules) return;
    const provider = this.deps
      .runnerOf(sessionId)
      .providers()
      .find((p) => p.id === session.provider);
    if (provider?.capabilities.preToolHooks) return;
    this.told.add(sessionId);
    this.deps.store.append([
      agentEventToNewEvent(sessionId, {
        type: "item.completed",
        threadId: event.threadId,
        turnId: event.turnId,
        item: {
          id: `pre-tool-unenforced-${event.turnId}`,
          kind: "notice",
          status: "completed",
          level: "warning",
          code: PRE_TOOL_HOOK_NOTICE,
          message: `This project has pre_tool hooks, but ${provider?.displayName ?? session.provider} can't enforce them: its tool calls run without those checks.`,
        },
      }),
    ]);
  }

  private async afterTool(
    sessionId: string,
    event: AgentEventOf<"item.completed">,
    toolName: string,
  ): Promise<void> {
    if (this.stopped) return;
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session || !hooksAllowed(session) || session.rootThreadId !== event.threadId) return;
    const hooks = this.projectHooks(session).filter(
      (hook) => hook.event === "post_tool" && hookMatches(hook, toolName),
    );
    await this.run(session, "post_tool", hooks, event.turnId, event.threadId, toolName);
  }

  private async afterTurn(sessionId: string, event: AgentEventOf<"turn.completed">): Promise<void> {
    if (this.stopped) return;
    const session = this.deps.repo.find(sessionId)?.session;
    if (!session || !hooksAllowed(session) || session.rootThreadId !== event.threadId) return;
    // A compaction changes no files and finishes no work: no hook follows it.
    if (this.deps.repo.turn(sessionId, event.turnId)?.kind === "compact") return;
    const hooks = this.projectHooks(session).filter((hook) => hook.event === "turn_end");
    await this.run(session, "turn_end", hooks, event.turnId, event.threadId);
  }

  /** The project's hooks, read from its own folder at event time (never a worktree's copy). */
  private projectHooks(session: Session): ProjectHook[] {
    if (!session.projectId) return [];
    const project = this.deps.project(session.projectId);
    if (!project) return [];
    return readProjectConfig(project.path)?.hooks ?? [];
  }

  private async run(
    session: Session,
    event: Extract<HookEvent, "post_tool" | "turn_end">,
    hooks: ProjectHook[],
    turnId: string,
    threadId: string,
    toolName?: string,
  ): Promise<void> {
    if (hooks.length === 0) return;
    const project = session.projectId ? this.deps.project(session.projectId) : undefined;
    for (const hook of hooks) {
      if (this.stopped) return;
      const timeoutMs = hookTimeoutMs(hook);
      const base = {
        event,
        command: hook.command,
        ...(hook.matcher ? { matcher: hook.matcher } : {}),
        ...(toolName ? { toolName } : {}),
      };
      let data: HookRunData;
      try {
        const result = await this.deps.runnerOf(session.id).request(
          {
            name: "hook.run",
            sessionId: session.id,
            cwd: session.cwd,
            command: hook.command,
            timeoutMs,
            ...(project?.agentCiEnv === false ? { ciEnv: false } : {}),
          },
          timeoutMs + RUNNER_MARGIN_MS,
        );
        data = {
          ...base,
          status: result.cancelled
            ? "cancelled"
            : result.timedOut
              ? "timed_out"
              : result.exitCode === 0
                ? "passed"
                : "failed",
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          ...(result.output ? { output: result.output } : {}),
          ...(result.truncated ? { truncated: true } : {}),
        };
      } catch (error) {
        // The runner went away or the folder is gone: the hook can't finish.
        data = { ...base, status: "cancelled", exitCode: null, error: errorMessage(error) };
      }
      this.card(session.id, turnId, threadId, data);
    }
  }

  /** Write the run's card into the turn it followed. */
  private card(sessionId: string, turnId: string, threadId: string, data: HookRunData): void {
    const item: Item = {
      // A restart resets the counter: the timestamp keeps two runs of one turn apart.
      id: hookRunItemId(turnId, `${data.event}-${Date.now().toString(36)}-${++this.runNo}`),
      kind: "notice",
      status: "completed",
      level: data.status === "passed" ? "info" : "warning",
      code: HOOK_RUN_NOTICE,
      message: hookMessage(data),
      data,
    };
    try {
      this.deps.store.append([
        agentEventToNewEvent(sessionId, {
          type: "item.completed",
          threadId,
          turnId,
          item,
        }),
      ]);
    } catch (error) {
      this.deps.log?.(`hooks for ${sessionId}: card: ${errorMessage(error)}`);
    }
  }
}

/**
 * Whether hooks may run for the session: agent sessions only (the orchestrator and PMs are
 * read-only on every provider), never while planning or at the `read_only` level. A hook thus
 * never has more power than the session it runs in.
 */
export function hooksAllowed(session: Pick<Session, "role" | "planMode" | "autonomy">): boolean {
  return session.role === "agent" && session.planMode !== true && session.autonomy !== "read_only";
}

/** One line for the card: what ran and how it ended. */
export function hookMessage(data: HookRunData): string {
  const seconds =
    data.durationMs === undefined ? "" : ` in ${(data.durationMs / 1000).toFixed(1)}s`;
  switch (data.status) {
    case "passed":
      return `Hook \`${data.command}\` passed${seconds}`;
    case "failed":
      return `Hook \`${data.command}\` failed (exit ${data.exitCode ?? "unknown"})${seconds}`;
    case "timed_out":
      return `Hook \`${data.command}\` timed out${seconds}`;
    case "cancelled":
      return `Hook \`${data.command}\` was cancelled${data.error ? `: ${data.error}` : ""}`;
    default:
      return `Hook \`${data.command}\` is running`;
  }
}
