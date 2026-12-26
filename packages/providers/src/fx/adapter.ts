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
import { detectFx } from "./detect";
import { fxModelInfos } from "./models";
import { FX_ACP_ARGS, type FxProbe, probeFx } from "./probe";

export const FX_PROVIDER_ID = "fx";

/**
 * How CodeDen drives `fx acp`. fx's ACP modes are its permission modes (`auto`, `ask`,
 * `full-access`); `ask` makes every action a permission request, so CodeDen's policy
 * decides it. A mode change is saved by fx as the user's permission mode, so CodeDen
 * only sets the one it needs. No plan or read-only mode exists to map.
 */
export const FX_AGENT: AcpAgentSpec = {
  label: "fx",
  args: FX_ACP_ARGS,
  modes: { agent: "ask" },
  effortOption: "effort",
};

/** Only capabilities wired through the client. The handshake and session refine these. */
const BASE_CAPABILITIES: ProviderCapabilities = {
  resume: true,
  steer: false,
  interrupt: true,
  approvals: true,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: false,
  images: false,
  planMode: false,
  reasoningEffort: true,
  mcp: true,
  skills: false,
  liveAutonomy: true,
  readOnly: false,
  // Refined by the handshake below: suspension resumes through `session/load` (#99).
  resumable: false,
  // Follows the reported MCP reach below, like `mcp`.
  backgroundShell: true,
};

export interface FxAdapterOptions {
  executable?: ResolvedCommand;
  /** Where to look for the CLI (tests); default PATH, then its installer's folder. */
  locate?: LocateOptions;
  /** Max time for a probe (detection). */
  probeTimeoutMs?: number;
  startTimeoutMs?: number;
  interruptTimeoutMs?: number;
}

/** fx through its ACP server (`fx acp`), one process per session (§7.2). */
export class FxAdapter implements ProviderAdapter {
  readonly id = FX_PROVIDER_ID;
  readonly displayName = "fx";
  private readonly catalog = new ModelCatalog(fxModelInfos({}));
  private info: AcpInitializeResult | undefined;
  private found: ResolvedCommand | undefined;

  constructor(private readonly options: FxAdapterOptions = {}) {}

  /** The CLI to run: a given copy, the one detection found, else one looked up now. */
  private async executable(): Promise<ResolvedCommand> {
    if (this.options.executable) return this.options.executable;
    if (this.found) return this.found;
    const lookup = await findExecutable("fx", {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      ...this.options.locate,
    });
    if (!lookup.command) {
      // Found but unverified: surface the real failure, not an absence (#123).
      if (lookup.unverified?.length) throw new Error(unverifiedMessage("fx", lookup.unverified));
      throw new Error("fx is not installed (no `fx` on PATH)");
    }
    this.found = lookup.command;
    return this.found;
  }

  async detect(): Promise<ProviderStatus> {
    // A reinstall or an uninstall since the last detection: look again.
    this.found = undefined;
    return detectFx({
      ...(this.options.executable ? { executable: this.options.executable } : {}),
      ...(this.options.locate ? { locate: this.options.locate } : {}),
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      probe: (exe) => this.probe(exe),
    });
  }

  /** What the CLI reported in `initialize` refines resume, images and MCP. */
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

  /** The session supplies account-specific models and effort levels. */
  onModelsChanged(listener: () => void): () => void {
    return this.catalog.subscribe(listener);
  }

  async openSession(opts: SessionOptions, processes?: AgentProcesses): Promise<ProviderSession> {
    const executable = await this.executable();
    const session = new AcpSession(opts, {
      executable,
      spec: FX_AGENT,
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

  /** A session reported its models and modes: they are the account's current ones. */
  private onSetup(setup: AcpSessionSetup, info: AcpInitializeResult): void {
    this.info = info;
    const reported = modelsOf(setup);
    if (reported?.models.length) this.catalog.set(fxModelInfos(setup, this.catalog.list()));
  }

  /** Detection found a copy: sessions run it, after the handshake shows its flags. */
  private async probe(exe: ResolvedCommand): Promise<FxProbe> {
    this.found = exe;
    const result = await probeFx(exe, {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
    });
    if (result.info) this.info = result.info;
    return result;
  }
}

/** A session that couldn't start because fx isn't signed in says how to sign in. */
function signInError(error: unknown): unknown {
  if (classifyAcpError(error) !== "auth") return error;
  return new ProviderSessionError("not_logged_in", "fx is not signed in. Run `fx login`.", "auth");
}
