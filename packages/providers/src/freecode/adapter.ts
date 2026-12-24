import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import type { ProviderAdapter, ProviderSession } from "../adapter";
import { FreecodeMailbox } from "./mailbox";
import { FREECODE_MODEL_IDS, freecodeModelInfos } from "./models";
import { FREECODE_TIMINGS, FreecodeSession, type FreecodeTimings } from "./session";
import { installFreecodeSkill } from "./skill";

export const FREECODE_PROVIDER_ID = "freecode";

const CAPABILITIES: ProviderCapabilities = {
  resume: true,
  steer: false,
  interrupt: true,
  // The app asks for its own approvals, in its own window.
  approvals: false,
  userQuestions: false,
  subagents: false,
  rollback: false,
  fork: false,
  images: false,
  planMode: false,
  reasoningEffort: false,
  mcp: false,
  skills: false,
  readOnly: false,
};

export interface FreecodeAdapterOptions {
  /** freecode's own folder (default `~/.freecode`). */
  home?: string;
  /** The installed app (default: where its installer puts it). */
  app?: string;
  timings?: Partial<FreecodeTimings>;
  /** How often to look which models are being listened for. */
  watchMs?: number;
}

/**
 * The freecode desktop app. It has no API or CLI, so its own agent does the talking: a skill
 * CodeDen installs has it wait for CodeDen's messages in a shared folder and write replies back.
 * The user signs in, picks the model and starts it in the app; CodeDen never touches the app's
 * account, windows or ads.
 */
export class FreecodeAdapter implements ProviderAdapter {
  readonly id = FREECODE_PROVIDER_ID;
  readonly displayName = "freecode";
  private readonly home: string;
  private readonly mailbox: FreecodeMailbox;
  private listening: ReadonlySet<string> = new Set();
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: FreecodeAdapterOptions = {}) {
    this.home = options.home ?? join(homedir(), ".freecode");
    this.mailbox = new FreecodeMailbox(join(this.home, "codeden"));
  }

  async detect(): Promise<ProviderStatus> {
    const app = this.options.app ?? appPath();
    const installed = app !== null && existsSync(app);
    const issues: ProviderStatus["issues"] = [];
    if (installed) {
      await installFreecodeSkill(this.home).catch((error: unknown) => {
        issues.push({
          code: "detect_failed",
          message: `Couldn't add CodeDen's skill to freecode: ${String(error)}`,
        });
      });
    }
    return {
      providerId: this.id,
      installed,
      version: null,
      executablePath: installed ? app : null,
      loggedIn: null,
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
    return freecodeModelInfos(this.listening);
  }

  async refreshModels(): Promise<void> {
    const now = new Set<string>();
    for (const id of FREECODE_MODEL_IDS) if (await this.mailbox.listening(id)) now.add(id);
    const same = now.size === this.listening.size && [...now].every((m) => this.listening.has(m));
    if (same) return;
    this.listening = now;
    for (const listener of this.listeners) listener();
  }

  onModelsChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    this.timer ??= setInterval(
      () => void this.refreshModels().catch(() => undefined),
      this.options.watchMs ?? 5_000,
    );
    this.timer.unref();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      clearInterval(this.timer);
      this.timer = undefined;
    };
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    return new FreecodeSession(opts, this.mailbox, {
      ...FREECODE_TIMINGS,
      ...this.options.timings,
    });
  }
}

function appPath(): string | null {
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    return local ? join(local, "Programs", "freecode", "freecode.exe") : null;
  }
  return process.platform === "darwin" ? "/Applications/freecode.app" : null;
}
