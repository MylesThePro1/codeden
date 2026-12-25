import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import { modelsOf } from "../acp/config";
import { classifyAcpError } from "../acp/errors";
import type { AcpAgentSpec } from "../acp/extensions";
import type { AcpInitializeResult, AcpSessionSetup } from "../acp/protocol";
import { AcpSession } from "../acp/session";
import { type ProviderAdapter, type ProviderSession, ProviderSessionError } from "../adapter";
import { ModelCatalog } from "../models";
import type { AgentProcesses } from "../util/agent-process";
import { unverifiedMessage } from "../util/detect-exe";
import type { ResolvedCommand } from "../util/exec";
import { findExecutable, type LocateOptions } from "../util/locate";
import { detectGrok } from "./detect";
import { fallbackGrokModels, grokModelInfos } from "./models";
import { GROK_ACP_ARGS, type GrokProbe, probeGrok } from "./probe";

export const GROK_PROVIDER_ID = "grok";

/**
 * How CodeDen drives `grok agent stdio` (docs.x.ai/build/cli/headless-scripting). The ACP page
 * documents `initialize`, `authenticate`, `session/new`, `session/prompt` and `session/update`
 * only: no modes, effort option or vendor extensions are claimed here. `authenticate` selects
 * the cached login and marks it headless, as the docs' own example does, so the CLI never opens
 * a sign-in flow of its own.
 */
export const GROK_AGENT: AcpAgentSpec = {
  label: "Grok Build",
  args: GROK_ACP_ARGS,
  authMethod: "cached_token",
  authParams: { _meta: { headless: true } },
  modes: { agent: "default" },
};

/** The session's spec: an `XAI_API_KEY` in the environment signs in as `xai.api_key`. */
export function grokAgentFor(env: Record<string, string> | undefined): AcpAgentSpec {
  return (env?.XAI_API_KEY ?? process.env.XAI_API_KEY)
    ? { ...GROK_AGENT, authMethod: "xai.api_key" }
    : GROK_AGENT;
}

/**
 * Honest flags. Approvals go through ACP permission requests, decided by CodeDen's policy for
 * every call (so autonomy changes apply live); read-only is enforced by that policy, since no
 * read-only mode is documented. Images, MCP reach, resume and idle suspension follow what the
 * CLI reports in `initialize`/`session/new`. Not claimed: plan mode, steering, questions,
 * subagents, rollback, fork, reasoning effort, skills, on-demand compaction and a utility
 * model, none of which the ACP docs describe.
 */
const BASE_CAPABILITIES: ProviderCapabilities = {
  resume: false,
  steer: false,
  interrupt: true,
  approvals: true,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: false,
  images: false,
  planMode: false,
  reasoningEffort: false,
  mcp: true,
  skills: false,
  liveAutonomy: true,
  readOnly: true,
  resumable: false,
  backgroundShell: true,
};

export interface GrokAdapterOptions {
  executable?: ResolvedCommand;
  /** Where to look for the CLI (tests); default PATH, then its installer's folders. */
  locate?: LocateOptions;
  /** Max time for a probe (detection). */
  probeTimeoutMs?: number;
  startTimeoutMs?: number;
  interruptTimeoutMs?: number;
}

/** Grok Build through its ACP server (`grok agent stdio`), one process per session (§7.2). */
export class GrokAdapter implements ProviderAdapter {
  readonly id = GROK_PROVIDER_ID;
  readonly displayName = "Grok Build";
  private readonly catalog = new ModelCatalog(fallbackGrokModels());
  private info: AcpInitializeResult | undefined;
  private found: ResolvedCommand | undefined;

  constructor(private readonly options: GrokAdapterOptions = {}) {}

  /** The CLI to run: a given copy, the one detection found, else one looked up now. */
  private async executable(): Promise<ResolvedCommand> {
    if (this.options.executable) return this.options.executable;
    if (this.found) return this.found;
    const lookup = await findExecutable("grok", {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      ...this.options.locate,
    });
    if (!lookup.command) {
      // Found but unverified: surface the real failure, not an absence (#123).
      if (lookup.unverified?.length) {
        throw new Error(unverifiedMessage("Grok Build", lookup.unverified));
      }
      throw new Error("Grok Build is not installed (no `grok` on PATH)");
    }
    this.found = lookup.command;
    return this.found;
  }

  async detect(): Promise<ProviderStatus> {
    // A reinstall or an uninstall since the last detection: look again.
    this.found = undefined;
    return detectGrok({
      ...(this.options.executable ? { executable: this.options.executable } : {}),
      ...(this.options.locate ? { locate: this.options.locate } : {}),
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      probe: (exe) => this.probe(exe),
    });
  }

  /** What the CLI reported in `initialize` refines resume, suspension, images and MCP. */
  capabilities(): ProviderCapabilities {
    const caps = this.info?.agentCapabilities;
    return {
      ...BASE_CAPABILITIES,
      ...(caps
        ? {
            resume: caps.loadSession === true,
            resumable: caps.loadSession === true,
            images: caps.promptCapabilities?.image === true,
            mcp: caps.mcpCapabilities?.http === true,
            backgroundShell: caps.mcpCapabilities?.http === true,
          }
        : {}),
    };
  }

  models(): ModelInfo[] {
    return this.catalog.list();
  }

  /** The session supplies the account's models. */
  onModelsChanged(listener: () => void): () => void {
    return this.catalog.subscribe(listener);
  }

  async openSession(opts: SessionOptions, processes?: AgentProcesses): Promise<ProviderSession> {
    const executable = await this.executable();
    const session = new AcpSession(opts, {
      executable,
      spec: grokAgentFor(opts.env),
      ...(processes ? { processes } : {}),
      onSetup: (setup, info) => this.onSetup(setup, info),
      ...(this.options.startTimeoutMs ? { startTimeoutMs: this.options.startTimeoutMs } : {}),
      ...(this.options.interruptTimeoutMs
        ? { interruptTimeoutMs: this.options.interruptTimeoutMs }
        : {}),
    });
    try {
      await session.start();
    } catch (error) {
      await session.close();
      throw signInError(error);
    }
    return session;
  }

  /** A session reported its models: they are the account's current list. */
  private onSetup(setup: AcpSessionSetup, info: AcpInitializeResult): void {
    this.info = info;
    if (modelsOf(setup)?.models.length) this.catalog.set(grokModelInfos(setup));
  }

  private async probe(exe: ResolvedCommand): Promise<GrokProbe> {
    this.found = exe;
    const result = await probeGrok(exe, {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
    });
    if (result.info) this.info = result.info;
    return result;
  }
}

/** A session that couldn't start because Grok Build isn't signed in says how to sign in. */
function signInError(error: unknown): unknown {
  if (classifyAcpError(error) !== "auth") return error;
  return new ProviderSessionError(
    "not_logged_in",
    "Grok Build is not signed in. Run `grok login`.",
    "auth",
  );
}
