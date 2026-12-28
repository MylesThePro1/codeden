import type {
  AgentEvent,
  AutonomyLevel,
  ErrorKind,
  ModelInfo,
  ModelSpeed,
  ProjectModels,
  ProviderCapabilities,
  ProviderHistoryEntry,
  ProviderHistoryHideResult,
  ProviderInfo,
  ProviderStatus,
  ReasoningEffort,
  RouterRuntime,
  RuntimeResponse,
  SessionOptions,
  UserInput,
} from "@codeden/contracts";
import { withDataPolicy } from "./data-policy";
import type { AgentProcesses } from "./util/agent-process";
import type { UtilityModel } from "./utility";

/** What the project's `pre_tool` hooks said about one tool call. */
export interface PreToolVerdict {
  /** Set: the call must not run, and this is what the agent is told. */
  blocked?: string;
  /** Hooks that could not answer, for the user. */
  warnings: string[];
}

/** Runs the project's matching `pre_tool` hooks before a tool call. Never rejects. */
export type PreToolGate = (
  call: { toolName: string; input: unknown },
  signal?: AbortSignal,
) => Promise<PreToolVerdict>;

/**
 * A provider adapter (§7.1), loaded by the runner. One instance per provider; it opens any
 * number of sessions. Adapters translate provider-native protocols into `AgentEvent`s and
 * never leak provider-specific shapes.
 */
export interface ProviderAdapter {
  /** `claude`, `codex`, `fake`, ... */
  readonly id: string;
  readonly displayName: string;
  /** Installed? Version? Logged in? (§14). Must not throw; report problems as issues. */
  detect(): Promise<ProviderStatus>;
  /** Honest capability flags (Principle 5). */
  capabilities(): ProviderCapabilities;
  /** Models the provider offers (the last known list; see `refreshModels`). */
  models(): ModelInfo[];
  /** `ProviderInfo.modelsChecked`. Optional: without it the list is taken as it is. */
  modelsChecked?(): boolean;
  /**
   * Ask the provider for its current model list, without a session or a turn, and keep it for
   * `models()`. Optional. Must not throw: on failure `models()` keeps its last good list, or
   * an honest fallback.
   */
  refreshModels?(opts?: RefreshModelsOptions): Promise<void>;
  /**
   * The models for one project, with the project's own config (in `projectDir`, its main
   * checkout) included, kept per project; `refresh` asks the provider again. Present exactly
   * when `capabilities().projectModels`. Must not throw: problems come back as `warnings`.
   */
  projectModels?(projectDir: string, opts?: { refresh?: boolean }): Promise<ProjectModels>;
  /**
   * Call `listener` whenever `models()` changes (discovery, a session reporting its models).
   * Optional. Returns the unsubscribe function.
   */
  onModelsChanged?(listener: () => void): () => void;
  /**
   * `processes`: every process the session starts is followed there from its start, so whoever
   * opens it can tell when the agent is gone, and end it, also before this resolves. A process
   * several sessions share is never put there. `ctx.signal` aborts a still-opening start (#114):
   * an adapter that can stop its start-up passes it through; the runner bounds the open with its
   * own timeout either way and closes a session that opens late.
   */
  openSession(
    opts: SessionOptions,
    processes?: AgentProcesses,
    ctx?: { signal?: AbortSignal; preTool?: PreToolGate },
  ): Promise<ProviderSession>;
  /**
   * Copy the conversation behind `resumeToken` into a new one and return the copy's resume
   * token; the original is never written to. Present exactly when `capabilities().fork`.
   * `cwd` is an existing folder of the project (the copy is resumed from its own worktree).
   */
  forkConversation?(resumeToken: string, opts: ForkConversationOptions): Promise<string>;
  /**
   * Which of `resumeTokens` (conversations CodeDen recorded) the provider's own apps list as the
   * user's history. Looks at no other conversation. Present exactly when
   * `capabilities().vendorHistory`.
   */
  listVendorHistory?(resumeTokens: string[]): Promise<ProviderHistoryEntry[]>;
  /**
   * Hide these conversations from the provider's own apps, keeping them resumable. Touches no
   * other conversation. Present exactly when `capabilities().vendorHistory`.
   */
  hideVendorHistory?(resumeTokens: string[]): Promise<ProviderHistoryHideResult>;
  /** One-shot, tool-less model calls for side jobs (§7.4), when the provider supports them. */
  utilityModel?(): UtilityModel;
  /**
   * Runtime provider settings the server owns (`provider.configure`), here the user's
   * routers: the whole list, applied to the servers started from now on. Optional: an
   * adapter with nothing to configure ignores it. Must not throw.
   */
  configureRouters?(routers: readonly RouterRuntime[]): void;
}

/** Options for `ProviderAdapter.forkConversation`. */
export interface ForkConversationOptions {
  /** An existing folder of the project, for providers that run a process to fork. */
  cwd: string;
  /**
   * Copy only through the turn that reported this fork point (`forkPoint` on a root turn's
   * end event); later turns are left out. When the conversation no longer holds that point
   * (it was replaced or deleted), throws a `ProviderSessionError` with code
   * `FORK_POINT_MISSING`, never falling back to a whole copy. Only adapters that report fork
   * points get one.
   */
  upTo?: string;
}

/** `ProviderSessionError` code: the conversation doesn't hold the fork point it was asked for. */
export const FORK_POINT_MISSING = "fork_point_missing";

/** What a session's last interrupt could confirm about what it stopped. */
export interface InterruptOutcome {
  /**
   * True when the stop could not be confirmed: the agent behind the stopped process may still
   * be running. False means the stop went through the agent itself (a Ctrl+C it answered).
   */
  mayBeRunning: boolean;
  /** Why the stop could not be confirmed, for whoever shows it. */
  reason?: string;
}

/** Options for `ProviderAdapter.refreshModels`. */
export interface RefreshModelsOptions {
  /**
   * Skip the refresh when the provider confirmed its list less than this long ago and its
   * executable has not changed since. Without it, the provider is always asked.
   */
  maxAgeMs?: number;
}

/** A live provider session. */
export interface ProviderSession {
  /** Normalized event stream. Ends after `close()` or when the provider process exits. */
  readonly events: AsyncIterable<AgentEvent>;
  /** Start a turn. Rejects if a turn is already running. */
  send(input: UserInput): Promise<void>;
  /** Inject input into the running turn. Present only when `capabilities().steer`. */
  steer?(input: UserInput): Promise<void>;
  /** Stop the running turn; emits `turn.interrupted`. No-op when idle. */
  interrupt(): Promise<void>;
  /**
   * How the last `interrupt` ended. Present exactly on sessions that can stop an agent they
   * cannot fully confirm (`interrupt` ended its process without the agent answering).
   */
  interruptOutcome?(): InterruptOutcome;
  /**
   * Compact the conversation now, as a turn of its own: `turn.started`, the provider's
   * compaction notices ("Compacting the conversation…", then "Context compacted" or a failure),
   * and the turn's end. Adds no user message. Rejects with a `turn_running` `ProviderSessionError`
   * while a turn runs. Present exactly when `capabilities().compact`. `opts.focus` (a guided
   * summary) is passed only when `capabilities().compactFocus`; adapters that don't report it
   * never receive one.
   */
  compact?(opts?: CompactOptions): Promise<void>;
  /** Answer an `approval_request` or `user_question` by its `requestId`. */
  respond(requestId: string, response: RuntimeResponse): Promise<void>;
  /**
   * Change model and/or effort for the next turn (`null` = provider default). Optional:
   * without it, CodeDen applies the change by reopening the session through its resume token.
   */
  configure?(change: SessionConfigChange): Promise<void>;
  /**
   * Change the autonomy level (§11.2). With `capabilities().liveAutonomy` it applies from the
   * next tool call, even inside a running turn; otherwise from the next turn. Approvals
   * already waiting stay waiting. Optional: without it, the level applies on the next resume.
   */
  setAutonomy?(level: AutonomyLevel): Promise<void>;
  /**
   * Turn plan mode on or off. Present only when `capabilities().planMode`. On: the agent plans
   * without editing and asks to implement through a `plan` approval. Off: the session returns
   * to its autonomy level. A session that leaves plan mode on its own (the plan was approved)
   * reports it with `session.updated { planMode: false }`.
   */
  setPlanMode?(on: boolean): Promise<void>;
  /**
   * Release the resident process (or query) while keeping this session usable (#99): the next
   * `send`/`compact` starts it again and resumes the same conversation from `resumeToken()`,
   * with model, autonomy and plan state re-applied. Present exactly when
   * `capabilities().resumable`. Resolves when no process is left (already suspended); rejects
   * with a `busy` `ProviderSessionError` — leaving everything running — when a turn runs, an
   * approval or question is open, a subagent run or other background work is in progress, no
   * resume token exists yet, or a resume would drop live state the provider can't restore.
   */
  suspend?(): Promise<void>;
  /**
   * Close the session and end `events`. Idempotent. The provider's process ends in its own time
   * after that: `AgentProcesses` (`openSession`) says when it is gone.
   */
  close(): Promise<void>;
  /** Provider session/thread id for resume, once known. */
  resumeToken(): string | undefined;
}

/** Options for `ProviderSession.compact`. */
export interface CompactOptions {
  /** Summarize keeping what this names; only sent where `capabilities().compactFocus`. */
  focus?: string;
}

/** A mid-session model/effort change (`session.configure`). Absent keys stay unchanged. */
export interface SessionConfigChange {
  model?: string | null;
  effort?: ReasoningEffort | null;
  speed?: ModelSpeed | null;
  /**
   * Whether the new model is known to may train (#10, #94): sent with a model change so the
   * session's policy rechecks it from the next turn instead of keeping the label from open.
   */
  modelMayTrain?: boolean;
}

/**
 * Session options ready to open (`SessionOptions.forkFrom`): with `forkFrom` and no
 * `resumeToken`, the conversation is copied first (`forkConversation`) and the session resumes
 * the copy. A `resumeToken` wins. A provider that can't fork refuses, rather than quietly
 * opening a conversation without the history.
 */
export async function withFork(
  adapter: ProviderAdapter,
  opts: SessionOptions,
): Promise<SessionOptions> {
  if (!opts.forkFrom || opts.resumeToken) return opts;
  if (!adapter.capabilities().fork || !adapter.forkConversation) {
    throw new ProviderSessionError(
      "unsupported",
      `${adapter.displayName} cannot fork a conversation`,
    );
  }
  const resumeToken = await adapter.forkConversation(opts.forkFrom, { cwd: opts.cwd });
  return { ...opts, resumeToken };
}

/** Static description of an adapter, as sent in the runner handshake. Models carry their data-use label (#10). */
export function providerInfo(adapter: ProviderAdapter): ProviderInfo {
  return {
    id: adapter.id,
    displayName: adapter.displayName,
    capabilities: adapter.capabilities(),
    models: withDataPolicy(adapter.id, adapter.models()),
    ...(adapter.modelsChecked ? { modelsChecked: adapter.modelsChecked() } : {}),
  };
}

/**
 * Error thrown by sessions for invalid calls (unknown request id, turn already running), and by
 * `openSession` when the provider can't run. `kind` classifies a refused open where the adapter
 * knows why (`setup`: the CLI is too old; `auth`: it isn't signed in), so CodeDen keeps new work
 * off the provider instead of trying it again.
 */
export class ProviderSessionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly kind?: ErrorKind,
  ) {
    super(message);
    this.name = "ProviderSessionError";
  }
}
