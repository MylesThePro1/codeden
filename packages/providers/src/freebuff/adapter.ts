import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  FREEBUFF_PROVIDER_ID,
  type ModelInfo,
  type ProviderCapabilities,
  type ProviderStatus,
  type SessionOptions,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";
import { type ProviderAdapter, type ProviderSession, ProviderSessionError } from "../adapter";
import { AUTOMATIC_SEND_ENV, AUTOMATIC_SEND_PACE, Pacer, type PacerTimings } from "../util/pacer";
import type { PtyModule } from "../util/pty";
import {
  FREEBUFF_CLI_TIMINGS,
  FreebuffCli,
  type FreebuffCliTimings,
  findFreebuffCli,
  freebuffCliHome,
  freebuffCliVersion,
} from "./cli";
import {
  FREEBUFF_TIMINGS,
  type FreebuffAutomatic,
  FreebuffSession,
  type FreebuffTimings,
} from "./session";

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

export interface FreebuffAdapterOptions {
  /** The installed app (default: where its installer puts it). */
  app?: string | null;
  /** Where it keeps its chats (default `~/.config/freebuff-desktop`). */
  root?: string;
  timings?: Partial<FreebuffTimings>;
  /** The runner's terminals; without them nothing can be sent automatically. */
  pty?: () => PtyModule | null;
  /** The CLI's program and home (default: where its installer puts them). */
  cli?: { exe: string; home: string };
  cliTimings?: FreebuffCliTimings;
  pace?: PacerTimings;
}

/**
 * Freebuff. Its public rules want a person to send each message, so by default this shows what to
 * send in the desktop app and reads the answer. Automatic sending is only for users Freebuff gave
 * permission to: they turn it on in Settings, and it goes through Freebuff's own CLI.
 */
export class FreebuffAdapter implements ProviderAdapter {
  readonly id = FREEBUFF_PROVIDER_ID;
  readonly displayName = "Freebuff";

  private readonly pacer: Pacer;

  constructor(private readonly options: FreebuffAdapterOptions = {}) {
    this.pacer = new Pacer(options.pace ?? AUTOMATIC_SEND_PACE);
  }

  async detect(): Promise<ProviderStatus> {
    const app = this.app();
    const cli = this.options.app === undefined || this.options.cli ? this.cliPath() : null;
    const installed = (app !== null && existsSync(app)) || cli !== null;
    return {
      providerId: this.id,
      installed,
      // The CLI records its version where its installer puts it; the app doesn't say.
      version: cli ? freebuffCliVersion(this.options.cli?.home ?? freebuffCliHome()) : null,
      executablePath: app !== null && existsSync(app) ? app : cli,
      loggedIn: null,
      authMethod: null,
      account: null,
      loginExpiresAt: null,
      supported: true,
      issues: [],
      checkedAt: new Date().toISOString(),
    };
  }

  capabilities(): ProviderCapabilities {
    return { ...CAPABILITIES };
  }

  models(): ModelInfo[] {
    return [
      {
        id: "freebuff",
        label: "Freebuff",
        efforts: [],
        isDefault: true,
        free: true,
        dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
      },
    ];
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    const root = this.options.root ?? join(homedir(), ".config", "freebuff-desktop");
    const timings = { ...FREEBUFF_TIMINGS, ...this.options.timings };
    const automatic = opts.env?.[AUTOMATIC_SEND_ENV] === "1" ? this.automatic() : undefined;
    return new FreebuffSession(opts, root, timings, automatic);
  }

  private automatic(): FreebuffAutomatic {
    const exe = this.cliPath();
    if (!exe)
      throw new ProviderSessionError(
        "freebuff_cli_missing",
        "Automatic sending uses Freebuff's CLI. Run `npm install -g freebuff`, then `freebuff` once to sign in.",
        "setup",
      );
    const pty = this.options.pty?.();
    if (!pty)
      throw new ProviderSessionError(
        "pty_unavailable",
        "This runner has no terminals, so it can't send in Freebuff.",
        "setup",
      );
    const timings = this.options.cliTimings ?? FREEBUFF_CLI_TIMINGS;
    return {
      root: join(this.options.cli?.home ?? freebuffCliHome(), "projects"),
      open: (cwd, chat) => new FreebuffCli(pty, exe, cwd, chat, timings),
      pacer: this.pacer,
    };
  }

  private cliPath(): string | null {
    return this.options.cli ? this.options.cli.exe : findFreebuffCli();
  }

  private app(): string | null {
    if (this.options.app !== undefined) return this.options.app;
    if (process.platform === "win32") {
      const local = process.env.LOCALAPPDATA;
      return local ? join(local, "Programs", "@codebufffreebuff-desktop", "Freebuff.exe") : null;
    }
    return process.platform === "darwin" ? "/Applications/Freebuff.app" : null;
  }
}
