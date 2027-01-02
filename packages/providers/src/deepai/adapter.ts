import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import { type ProviderAdapter, type ProviderSession, ProviderSessionError } from "../adapter";
import type { AgentProcesses } from "../util/agent-process";
import type { PtyModule } from "../util/pty";
import { type DeepaiCli, defaultDeepaiHome, findDeepaiCli } from "./cli";
import { readDeepaiState } from "./models";
import { DeepaiSession } from "./session";

export const DEEPAI_PROVIDER_ID = "deepai";

const CAPABILITIES: ProviderCapabilities = {
  resume: true,
  steer: false,
  interrupt: true,
  // `--print` can't ask: its mode decides what runs.
  approvals: false,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: false,
  images: false,
  planMode: true,
  reasoningEffort: false,
  mcp: false,
  skills: false,
  readOnly: true,
};

export interface DeepaiAdapterOptions {
  /** DeepAI Code's own folder (default `~/.deepai-code`). */
  home?: string;
  cli?: DeepaiCli | null;
  /** The runner's node-pty, so a session's CLI gets a terminal and a stop can send it a Ctrl+C. */
  pty?: () => PtyModule | null;
}

/**
 * The CLI is DeepAI Code's desktop app, on Windows a GUI app: a ConPTY gives such a process
 * neither the prompt on stdin nor the streamed lines on stdout, so a turn there would print
 * nothing and end with no result. On Windows the CLI therefore always runs on pipes, where a
 * stop ends its process tree; elsewhere a terminal is used when one can be opened, so a stop
 * can send the Ctrl+C the client answers by interrupting the agent behind it.
 */
export function sessionTerminal(
  platform: NodeJS.Platform,
  pty?: () => PtyModule | null,
): (() => PtyModule | null) | undefined {
  return platform === "win32" ? undefined : pty;
}

/**
 * DeepAI Code through its own CLI (`deepai chat --print`), on the account signed in in its app.
 * Only the models that take none of the account's daily credits are offered.
 */
export class DeepaiAdapter implements ProviderAdapter {
  readonly id = DEEPAI_PROVIDER_ID;
  readonly displayName = "DeepAI Code";
  private readonly home: string;
  private list: ModelInfo[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: DeepaiAdapterOptions = {}) {
    this.home = options.home ?? defaultDeepaiHome();
  }

  private cli(): DeepaiCli | null {
    return this.options.cli === undefined ? findDeepaiCli() : this.options.cli;
  }

  async detect(): Promise<ProviderStatus> {
    const cli = this.cli();
    const state = await this.load();
    const issues: ProviderStatus["issues"] = [];
    if (cli && state.signedIn === false) {
      issues.push({ code: "not_logged_in", message: "Open the DeepAI Code app and sign in." });
    }
    return {
      providerId: this.id,
      installed: cli !== null,
      version: cli ? state.version : null,
      executablePath: cli?.command.path ?? null,
      loggedIn: cli ? state.signedIn : null,
      authMethod: null,
      account: null,
      loginExpiresAt: null,
      supported: true,
      issues,
      checkedAt: new Date().toISOString(),
    };
  }

  capabilities(): ProviderCapabilities {
    return { ...CAPABILITIES };
  }

  models(): ModelInfo[] {
    return this.list;
  }

  async refreshModels(): Promise<void> {
    await this.load();
  }

  onModelsChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async openSession(opts: SessionOptions, processes?: AgentProcesses): Promise<ProviderSession> {
    const cli = this.cli();
    if (!cli) throw new ProviderSessionError("not_installed", "DeepAI Code is not installed");
    return new DeepaiSession(
      opts,
      cli,
      this.home,
      processes,
      sessionTerminal(process.platform, this.options.pty),
    );
  }

  private async load() {
    const state = await readDeepaiState(this.home);
    if (JSON.stringify(state.models) !== JSON.stringify(this.list)) {
      this.list = state.models;
      for (const listener of this.listeners) listener();
    }
    return state;
  }
}
