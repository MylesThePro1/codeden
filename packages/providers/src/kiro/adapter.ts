import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import { agentCan, modelsOf } from "../acp/config";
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
import {
  detectKiro,
  isSupportedKiroVersion,
  KIRO_LOGIN_COMMAND,
  KIRO_MIN_VERSION,
  KIRO_UPGRADE_COMMAND,
  kiroTooOldMessage,
} from "./detect";
import { kiroExtensions } from "./extensions";
import { kiroModelInfos } from "./models";
import { kiroAllowListNotice } from "./permissions";
import { KIRO_ACP_ARGS, type KiroProbe, probeKiro } from "./probe";

export const KIRO_PROVIDER_ID = "kiro";

/**
 * How CodeDen drives `kiro-cli acp`: the V3 harness, `default` mode, and the `effortLevel`
 * option Kiro advertises for effort. No `authMethod`: CodeDen reuses the CLI's own sign-in and
 * never starts Kiro's browser login on its own.
 */
export const KIRO_AGENT: AcpAgentSpec = {
  label: "Kiro CLI",
  args: KIRO_ACP_ARGS,
  modes: { agent: "default" },
  effortOption: "effortLevel",
  extensions: kiroExtensions,
  allowListNotice: (cwd) => kiroAllowListNotice(cwd),
};

/**
 * Honest flags (Principle 5). Approvals go through Kiro's standard ACP permission requests,
 * decided by CodeDen's policy for every call (so autonomy changes apply live). Resume is
 * `session/load`; images, MCP reach and subagents follow what `initialize` reports. Not wired
 * up: plan mode (Kiro's modes over ACP are agent profiles, which CodeDen doesn't map to plan
 * mode), structured questions, steering, rollback, fork and on-demand compaction.
 */
const BASE_CAPABILITIES: ProviderCapabilities = {
  resume: true,
  steer: false,
  interrupt: true,
  approvals: true,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: false,
  images: true,
  planMode: false,
  reasoningEffort: true,
  mcp: true,
  skills: false,
  liveAutonomy: true,
  readOnly: true,
  // Refined by the handshake below: suspension resumes through `session/load` (#99).
  resumable: false,
  // Follows the reported MCP reach below, like `mcp`.
  backgroundShell: true,
};

export interface KiroAdapterOptions {
  executable?: ResolvedCommand;
  /** Where to look for the CLI (tests); default PATH, then the installer's folder. */
  locate?: LocateOptions;
  /** Max time for a probe (detection). */
  probeTimeoutMs?: number;
  startTimeoutMs?: number;
  interruptTimeoutMs?: number;
}

/** Kiro CLI through its ACP server (`kiro-cli acp`), one process per session (§7.2). */
export class KiroAdapter implements ProviderAdapter {
  readonly id = KIRO_PROVIDER_ID;
  readonly displayName = "Kiro CLI";
  private readonly catalog = new ModelCatalog(kiroModelInfos({}));
  private info: AcpInitializeResult | undefined;
  private found: { command: ResolvedCommand; version: string | null } | undefined;

  constructor(private readonly options: KiroAdapterOptions = {}) {}

  /** The CLI to run: a given copy, the one detection found, else one looked up now. */
  private async executable(): Promise<{ command: ResolvedCommand; version: string | null }> {
    if (this.options.executable) return { command: this.options.executable, version: null };
    if (this.found) return this.found;
    const lookup = await findExecutable("kiro-cli", {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      minVersion: KIRO_MIN_VERSION,
      ...this.options.locate,
    });
    if (!lookup.command) {
      // Found but unverified: surface the real failure, not an absence (#123).
      if (lookup.unverified?.length) {
        throw new Error(unverifiedMessage("Kiro CLI", lookup.unverified));
      }
      throw new Error("Kiro CLI is not installed (no `kiro-cli` on PATH)");
    }
    this.found = { command: lookup.command, version: lookup.version };
    return this.found;
  }

  async detect(): Promise<ProviderStatus> {
    // A reinstall or an uninstall since the last detection: look again.
    this.found = undefined;
    return detectKiro({
      ...(this.options.executable ? { executable: this.options.executable } : {}),
      ...(this.options.locate ? { locate: this.options.locate } : {}),
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
      probe: (exe, version) => this.probe(exe, version),
    });
  }

  /** What the CLI reported in `initialize` refines resume, images, MCP and subagents. */
  capabilities(): ProviderCapabilities {
    const info = this.info;
    const caps = info?.agentCapabilities;
    return {
      ...BASE_CAPABILITIES,
      ...(info && caps
        ? {
            resume: caps.loadSession === true,
            resumable: caps.loadSession === true,
            images: caps.promptCapabilities?.image === true,
            mcp: caps.mcpCapabilities?.http === true,
            backgroundShell: caps.mcpCapabilities?.http === true,
            subagents: agentCan(info, "subagents"),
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
    const { command, version } = await this.executable();
    if (version && !isSupportedKiroVersion(version)) {
      throw new ProviderSessionError(
        "version_unsupported",
        `${kiroTooOldMessage(version)}. Update it with \`${KIRO_UPGRADE_COMMAND}\`.`,
        "setup",
      );
    }
    const session = new AcpSession(opts, {
      executable: command,
      spec: KIRO_AGENT,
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

  /** A session reported its models: they are the account's current ones. */
  private onSetup(setup: AcpSessionSetup, info: AcpInitializeResult): void {
    this.info = info;
    const reported = modelsOf(setup);
    if (reported?.models.length) this.catalog.set(kiroModelInfos(setup, this.catalog.list()));
  }

  /** Detection found a supported copy: sessions run it, after the handshake shows its flags. */
  private async probe(exe: ResolvedCommand, version: string | null): Promise<KiroProbe> {
    this.found = { command: exe, version };
    const result = await probeKiro(exe, {
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
    });
    if (result.info) this.info = result.info;
    return result;
  }
}

/** A session that couldn't start because Kiro CLI isn't signed in says how to sign in. */
function signInError(error: unknown): unknown {
  if (classifyAcpError(error) !== "auth") return error;
  return new ProviderSessionError(
    "not_logged_in",
    `Kiro CLI is not signed in. Run \`${KIRO_LOGIN_COMMAND}\`.`,
    "auth",
  );
}
