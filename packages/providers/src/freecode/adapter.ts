import { homedir } from "node:os";
import { join } from "node:path";
import type {
  FreecodeTransport,
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import type { ProviderAdapter, ProviderSession } from "../adapter";
import { FreecodeApp, type FreecodeAppOptions } from "./app";
import { FreecodeUiSession } from "./ui-session";
import { FreecodeUiDriver, ProcessUiHelper, type FreecodeUiHelper } from "./ui";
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
  app?: FreecodeAppOptions;
  timings?: Partial<FreecodeTimings>;
  /** How CodeDen talks to the app: mailbox (old) or ui (new). */
  transport?: FreecodeTransport;
  /** Driver over the app's window (ui transport only). */
  helper?: FreecodeUiHelper;
  /** How often to look which models are being listened for. */
  watchMs?: number;
}

/**
 * The freecode desktop app. It has no API or CLI, so its own agent does the talking: a skill
 * CodeDen installs has it wait for CodeDen's messages in a shared folder and write replies back.
 * The user signs in, picks the model and starts it in the app. CodeDen opens the app when a
 * message needs it and reads the chat that answers, to show each step as it happens. It never
 * changes the app's chats, account or ads.
 */
export class FreecodeAdapter implements ProviderAdapter {
  readonly id = FREECODE_PROVIDER_ID;
  readonly displayName = "freecode";
  private readonly home: string;
  private readonly mailbox: FreecodeMailbox;
  private readonly app: FreecodeApp;
  private listening: ReadonlyMap<string, number> = new Map();
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: FreecodeAdapterOptions = {}) {
    this.home = options.home ?? join(homedir(), ".freecode");
    this.app = new FreecodeApp(options.app);
    this.mailbox = new FreecodeMailbox(join(this.home, "codeden"), () => this.app.closed());
  }

  async detect(): Promise<ProviderStatus> {
    const installed = this.app.installed();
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
      executablePath: installed ? this.app.path : null,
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
    const now = new Map<string, number>();
    for (const id of FREECODE_MODEL_IDS) {
      const chats = await this.mailbox.chatCount(id);
      if (chats > 0) now.set(id, chats);
    }
    const same =
      now.size === this.listening.size && [...now].every(([m, n]) => this.listening.get(m) === n);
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
    const timings = { ...FREECODE_TIMINGS, ...this.options.timings };
    const database = join(this.home, "native", "data", "opencode", "opencode.db");
    if (this.options.transport === "ui") {
      const driver = new FreecodeUiDriver(this.options.helper ?? new ProcessUiHelper(process.execPath, []));
      return new FreecodeUiSession(opts, driver, database);
    }
    return new FreecodeSession(opts, this.mailbox, this.app, timings, database);
  }
}
