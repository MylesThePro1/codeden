import { homedir } from "node:os";
import { join } from "node:path";
import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import { FREECODE_DEFAULT_MODEL } from "@codeden/contracts";
import type { ProviderAdapter, ProviderSession } from "../adapter";
import { FreecodeApp, type FreecodeAppOptions } from "./app";
import { AUTO_LISTEN_MODELS, FreecodeAutomation } from "./automation";
import { FreecodeMailbox } from "./mailbox";
import { FREECODE_MODEL_IDS, freecodeModelInfos } from "./models";
import type { PublishPullRequest } from "./publish";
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
  /** How a pull request is opened (default: `git push` and `gh`). */
  publish?: PublishPullRequest;
  /** How often to look which models are being listened for. */
  watchMs?: number;
  /**
   * Keep one chat per model listening automatically, through freecode's own scheduled
   * automation. Default true; pass false to leave starting the
   * chat to the user.
   */
  autoListen?: boolean;
}

/**
 * The freecode desktop app. It has no API or CLI, so its own agent does the talking: a skill
 * CodeDen installs has it wait for CodeDen's messages in a shared folder and write replies back.
 * The user signs in, picks the model and starts it in the app. CodeDen opens the app when a
 * message needs it and reads the chat that answers, to show each step as it happens. It never
 * changes the app's account or the chats the user started.
 */
export class FreecodeAdapter implements ProviderAdapter {
  readonly id = FREECODE_PROVIDER_ID;
  readonly displayName = "freecode";
  private readonly home: string;
  private readonly mailbox: FreecodeMailbox;
  private readonly app: FreecodeApp;
  private readonly automation: FreecodeAutomation;
  private listening: ReadonlyMap<string, number> = new Map();
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: FreecodeAdapterOptions = {}) {
    this.home = options.home ?? join(homedir(), ".freecode");
    this.app = new FreecodeApp(options.app);
    this.mailbox = new FreecodeMailbox(join(this.home, "codeden"), () => this.app.closed());
    this.automation = new FreecodeAutomation({ home: this.home });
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
      // Keep the default model listening on its own, through freecode's scheduled automation.
      // Only acts when the app is running (its engine is reachable) and nothing is set up yet.
      if (this.options.autoListen !== false && !this.app.closed()) {
        for (const model of AUTO_LISTEN_MODELS) await this.automation.ensureListener(model);
      }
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
    if (opts.autonomy === "unrestricted" || opts.autonomy === "full") {
      await this.automation.allowAll(opts.model ?? FREECODE_DEFAULT_MODEL);
    }
    const timings = { ...FREECODE_TIMINGS, ...this.options.timings };
    const database = join(this.home, "native", "data", "opencode", "opencode.db");
    return new FreecodeSession(
      opts,
      this.mailbox,
      this.app,
      timings,
      database,
      this.options.publish,
    );
  }
}
