import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import { UNKNOWN_MODEL_DATA_POLICY } from "@codeden/contracts";
import {
  type ForkConversationOptions,
  type ProviderAdapter,
  type ProviderSession,
  withFork,
} from "../adapter";
import { FakeSession } from "./session";

/** Options for the scripted Fake provider. */
export interface FakeProviderOptions {
  /** Provider id (default `fake`); a second scripted provider (`fake-alt`) exercises cross-provider flows. */
  id?: string;
  /** Display name (default derived from the id). */
  displayName?: string;
  /** Model list (default `fake-1`/`fake-2`); tests script data-use labels here. */
  models?: ModelInfo[];
  /** Delay between emitted events in ms (0 = yield only). Default 0. */
  delayMs?: number;
  /** Always raise an approval request before the tool call. Also triggered by `[approval]` in the prompt. */
  approval?: boolean;
  /** Always run a subagent child thread. Also triggered by `[subagent]` in the prompt. */
  subagent?: boolean;
  /** Emit a followups item at the end of each turn. Default true. */
  followups?: boolean;
  /** Assistant reply for a prompt. Default: `Echo: <prompt>`. */
  reply?: (prompt: string) => string;
  /**
   * A model whose endpoint is scripted as down (§7.3, #39): every turn on it fails with
   * OpenCode's exact "Endpoint is unavailable" error until the option is removed.
   */
  failEndpoint?: string;
}

const capabilities: ProviderCapabilities = {
  resume: true,
  steer: true,
  interrupt: true,
  approvals: true,
  userQuestions: false,
  subagents: true,
  rollback: false,
  fork: true,
  images: false,
  planMode: true,
  reasoningEffort: false,
  mcp: false,
  skills: false,
  liveAutonomy: true,
  readOnly: true,
  compact: true,
  // Scripted: a root turn's fork point is its own id, and `forkConversation({ upTo })` names it.
  rewind: true,
  // Scripted: the compaction turn records the focus it was given (`lastCompactFocus`).
  compactFocus: true,
  // Scripted: it needs no sign-in, so a sandbox's runner can host it (`credentialFree`).
  credentialFree: true,
  // Scripted: a suspension is just the notice on the next turn (#99).
  resumable: true,
  // Scripted list only: a listed model counts as answering a health probe (#80).
  healthProbe: "catalog",
  // Scripted sessions drive `run_background` in tests; the runner owns the trees either way.
  backgroundShell: true,
};

/**
 * Deterministic scripted provider for demos and tests (§7.2). Every turn streams:
 * user message, assistant message (word deltas), a todo list, a command tool call,
 * optionally an approval request (waits for `respond`) and a subagent child thread,
 * followups, usage, then `turn.completed`. Prompts containing `[fail]` fail the turn;
 * `[mcp]` adds an MCP tool call with a long JSON result before the command. In plan mode a
 * turn first proposes a plan and waits for its approval (`./plan`).
 */
export class FakeProvider implements ProviderAdapter {
  readonly id: string;
  readonly displayName: string;

  constructor(private readonly options: FakeProviderOptions = {}) {
    this.id = options.id ?? "fake";
    this.displayName = options.displayName ?? (this.id === "fake" ? "Fake (scripted)" : this.id);
  }

  async detect(): Promise<ProviderStatus> {
    return {
      providerId: this.id,
      installed: true,
      version: "1.0.0",
      executablePath: null,
      loggedIn: true,
      authMethod: "none",
      account: null,
      loginExpiresAt: null,
      supported: true,
      issues: [],
      checkedAt: new Date().toISOString(),
    };
  }

  capabilities(): ProviderCapabilities {
    return { ...capabilities };
  }

  models(): ModelInfo[] {
    if (this.options.models) return this.options.models;
    return [
      {
        id: "fake-1",
        label: "Fake 1",
        efforts: [],
        isDefault: true,
        dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
      },
      {
        id: "fake-2",
        label: "Fake 2",
        efforts: [],
        dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
      },
    ];
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    // One id counter per CodeDen session, kept across resumes: a resumed session's turns and
    // items must not reuse the ids its earlier turns already took in the same transcript
    // (real providers use fresh ids; an in-place rewind resumes the same session).
    const counter = this.counters.get(opts.sessionId) ?? { n: 0 };
    this.counters.set(opts.sessionId, counter);
    return new FakeSession(await withFork(this, opts), this.options, counter);
  }

  private readonly counters = new Map<string, { n: number }>();

  /**
   * A fork gets a conversation of its own, named after the one it copies and, with `upTo`,
   * the turn it ends with (`<token>:fork-<n>@<turn>`).
   */
  async forkConversation(resumeToken: string, opts?: ForkConversationOptions): Promise<string> {
    this.forks += 1;
    return `${resumeToken}:fork-${this.forks}${opts?.upTo ? `@${opts.upTo}` : ""}`;
  }

  private forks = 0;
}
