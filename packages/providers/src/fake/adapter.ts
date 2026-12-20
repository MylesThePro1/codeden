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
import type { FakeProviderOptions } from "./options";
import { FakeSession } from "./session";

export type { FakeProviderOptions } from "./options";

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
    // A test double stands in for a free model source: its models carry the explicit free
    // marker every selection point requires, so suites exercise the real policy unchanged.
    return [
      {
        id: "fake-1",
        label: "Fake 1",
        efforts: [],
        isDefault: true,
        free: true,
        dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
      },
      {
        id: "fake-2",
        label: "Fake 2",
        efforts: [],
        free: true,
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
