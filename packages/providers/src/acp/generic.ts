import {
  type AcpAgentSetting,
  type ModelInfo,
  type ProviderCapabilities,
  type ProviderStatus,
  type SessionOptions,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";
import { type ProviderAdapter, type ProviderSession, ProviderSessionError } from "../adapter";
import { ModelCatalog } from "../models";
import type { AgentProcesses } from "../util/agent-process";
import { type ResolvedCommand, resolveExecutable } from "../util/exec";
import type { LocateOptions } from "../util/locate";
import { DEFAULT_MODEL_ID } from "../util/model";
import { agentCan, modelsOf } from "./config";
import { classifyAcpError } from "./errors";
import type { AcpAgentSpec } from "./extensions";
import { probeAcpAgent } from "./probe";
import type { AcpInitializeResult, AcpSessionSetup } from "./protocol";
import { AcpSession } from "./session";

export interface GenericAcpAdapterOptions {
  /** A fixed executable (tests); otherwise `command` is resolved on PATH. */
  executable?: ResolvedCommand;
  /** Where to look for `command` (tests). */
  locate?: LocateOptions;
  /** Extra env vars for the probe (tests). */
  env?: Record<string, string>;
  /** Max time for the ACP handshake in detection. */
  probeTimeoutMs?: number;
  startTimeoutMs?: number;
  interruptTimeoutMs?: number;
}

/**
 * Any ACP-speaking agent the user registered, driven by the generic ACP client (§7.2): the
 * same session, prompt streaming and permission requests as the Cursor and Antigravity
 * adapters, without their vendor layers. Its capabilities are only what the ACP handshake
 * and session actually negotiate (Principle 5): nothing is simulated for an agent that
 * doesn't report it.
 */
export class GenericAcpAdapter implements ProviderAdapter {
  readonly id: string;
  private readonly catalog: ModelCatalog;
  private info: AcpInitializeResult | undefined;
  private found: ResolvedCommand | undefined;

  constructor(
    private agent: AcpAgentSetting,
    private readonly options: GenericAcpAdapterOptions = {},
  ) {
    this.id = agent.id;
    this.catalog = new ModelCatalog(fallbackAcpModels(agent.label));
  }

  get displayName(): string {
    return this.agent.label;
  }

  /**
   * The user changed this agent's command line, label or env names: run and list afresh.
   * The id never changes (it is the registry key).
   */
  update(agent: AcpAgentSetting): void {
    this.agent = agent;
    this.found = undefined;
    this.info = undefined;
    this.catalog.set(fallbackAcpModels(agent.label));
  }

  /** The executable to run: a given copy, or `command` on PATH. */
  private executable(): ResolvedCommand | undefined {
    if (this.options.executable) return this.options.executable;
    this.found ??= resolveExecutable(this.agent.command, this.options.locate ?? {});
    return this.found;
  }

  /**
   * Reach the agent with the ACP handshake (no session): installed, answering, and what it
   * supports. A reinstall or uninstall since the last detection is looked up again.
   */
  async detect(): Promise<ProviderStatus> {
    this.found = undefined;
    const probe = await probeAcpAgent({
      command: this.agent.command,
      args: this.agent.args,
      label: this.displayName,
      ...(this.options.env ? { env: this.options.env } : {}),
      ...(this.options.probeTimeoutMs ? { timeoutMs: this.options.probeTimeoutMs } : {}),
    });
    const executable = probe.executable ?? this.executable();
    // A failed probe is no handshake: don't keep reporting what an older one said.
    this.info = probe.info;
    const error = probe.error;
    return {
      providerId: this.id,
      installed: !!executable,
      version: probe.info?.agentInfo?.version ?? null,
      executablePath: executable?.path ?? null,
      loggedIn: null,
      authMethod: null,
      account: null,
      loginExpiresAt: null,
      supported: error?.code !== "protocol_mismatch",
      issues: error
        ? [
            {
              code:
                error.code === "not_installed"
                  ? "not_installed"
                  : error.code === "protocol_mismatch"
                    ? "version_unsupported"
                    : "detect_failed",
              message: error.message,
            },
          ]
        : [],
      checkedAt: new Date().toISOString(),
    };
  }

  /** Only what the ACP handshake reports: the rest stays off rather than being simulated. */
  capabilities(): ProviderCapabilities {
    const info = this.info;
    const caps = info?.agentCapabilities;
    return {
      resume: caps?.loadSession === true,
      steer: false,
      interrupt: true,
      approvals: true,
      userQuestions: false,
      subagents: info ? agentCan(info, "subagents") : false,
      rollback: false,
      fork: false,
      images: caps?.promptCapabilities?.image === true,
      planMode: false,
      reasoningEffort: false,
      mcp: caps?.mcpCapabilities?.http === true,
      skills: false,
      liveAutonomy: true,
      readOnly: false,
      resumable: caps?.loadSession === true,
      // CodeDen's background tool reaches the agent through its MCP server.
      backgroundShell: caps?.mcpCapabilities?.http === true,
    };
  }

  models(): ModelInfo[] {
    return this.catalog.list();
  }

  onModelsChanged(listener: () => void): () => void {
    return this.catalog.subscribe(listener);
  }

  async openSession(opts: SessionOptions, processes?: AgentProcesses): Promise<ProviderSession> {
    const executable = this.executable();
    if (!executable) {
      throw new ProviderSessionError(
        "not_installed",
        `${this.displayName} is not installed: no \`${this.agent.command}\` was found on PATH.`,
        "setup",
      );
    }
    const session = new AcpSession(opts, {
      executable,
      spec: this.spec(),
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
      throw startError(error, this.displayName);
    }
    return session;
  }

  /** How the generic client drives it: no vendor extensions, and no mode it could guess. */
  private spec(): AcpAgentSpec {
    return {
      label: this.displayName,
      args: this.agent.args,
      // Modes are the agent's own; CodeDen switches none unless an adapter knows them.
      modes: { agent: "" },
    };
  }

  /** A session reported its setup: its models are the account's current list. */
  private onSetup(setup: AcpSessionSetup, info: AcpInitializeResult): void {
    this.info = info;
    const reported = modelsOf(setup);
    if (reported?.models.length) {
      this.catalog.set(acpModelInfos(reported.models, this.displayName));
    }
  }
}

/** Until the agent lists its models: one entry that leaves the choice to the agent's config. */
export function fallbackAcpModels(label: string): ModelInfo[] {
  return [
    {
      id: DEFAULT_MODEL_ID,
      label: "Default",
      description: `The model ${label} selects by default`,
      efforts: [],
      isDefault: true,
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    },
  ];
}

/**
 * The models an ACP session reported, as CodeDen lists them: the default entry first, then
 * each model. Labels keep the full model id (the owner's rule), with the agent's own name
 * in front when it has one.
 */
export function acpModelInfos(
  models: readonly { id: string; name?: string; description?: string }[],
  label: string,
): ModelInfo[] {
  const seen = new Set<string>();
  const out: ModelInfo[] = fallbackAcpModels(label);
  for (const m of models) {
    if (!m.id || m.id === DEFAULT_MODEL_ID || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({
      id: m.id,
      label: m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id,
      ...(m.description ? { description: m.description } : {}),
      efforts: [],
      dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
    });
  }
  return out;
}

/** A failed session start, named: protocol mismatch, timeout, crash or missing login. */
function startError(error: unknown, label: string): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (/speaks ACP version/.test(message)) {
    return new ProviderSessionError("protocol_mismatch", message, "setup");
  }
  if (/did not answer within/.test(message)) {
    return new ProviderSessionError(
      "start_timeout",
      `${label} did not answer the ACP handshake in time.`,
      "setup",
    );
  }
  if (classifyAcpError(error) === "auth") {
    return new ProviderSessionError(
      "not_logged_in",
      `${label} is not signed in. Sign in with its own CLI first.`,
      "auth",
    );
  }
  if (/exited|not running/i.test(message)) {
    return new ProviderSessionError(
      "agent_crashed",
      `${label} stopped before its ACP session opened: ${message}`,
      "setup",
    );
  }
  return error;
}
