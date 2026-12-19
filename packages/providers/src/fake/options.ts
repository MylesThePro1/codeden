import type { ModelInfo } from "@codeden/contracts";

/** Options for the scripted Fake provider (`./adapter`). */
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
