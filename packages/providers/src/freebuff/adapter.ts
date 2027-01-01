import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  FREEBUFF_PROVIDER_ID,
  type ModelInfo,
  type ProviderCapabilities,
  type ProviderStatus,
  type SessionOptions,
  UNKNOWN_MODEL_DATA_POLICY,
} from "@codeden/contracts";
import {
  type ProviderAdapter,
  type ProviderSession,
  ProviderSessionError,
  type RefreshModelsOptions,
} from "../adapter";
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
  costDescription,
  FREEBUFF_SELECTED_MODEL_ID,
  type MenuModel,
  modelIdForName,
} from "./menu";
import {
  FREEBUFF_TIMINGS,
  type FreebuffAutomatic,
  FreebuffSession,
  type FreebuffTimings,
} from "./session";

export { FREEBUFF_SELECTED_MODEL_ID } from "./menu";

/** A stable folder the listing run works in, so the menu read registers one project. */
function listingDir(): string {
  const dir = join(tmpdir(), "codeden-freebuff-models");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // The CLI asks its own --cwd to exist; if the folder can't be made, the run fails alone.
  }
  return dir;
}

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
  /** The menu's rows as the CLI last showed them. */
  private menu: MenuModel[] = [];
  /** The row Freebuff's menu had focused when it was last read. */
  private selected: string | undefined;
  private menuAt = 0;
  private checked = false;
  private reading: Promise<void> | undefined;
  private readonly listeners = new Set<() => void>();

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

  /**
   * The models Freebuff's own /model menu offered when it was last read, plus `freebuff`,
   * which runs whatever Freebuff has selected. The list is never hard-coded: without a read
   * (no CLI, no terminals, no read yet) it is just that one entry.
   */
  models(): ModelInfo[] {
    const rows: ModelInfo[] = [
      {
        id: FREEBUFF_SELECTED_MODEL_ID,
        label: "Freebuff",
        description: "Whatever Freebuff has selected in its /model menu",
        efforts: [],
        isDefault: true,
        free: true,
        dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
      },
    ];
    const seen = new Set([FREEBUFF_SELECTED_MODEL_ID]);
    for (const model of this.menu) {
      const id = modelIdForName(model.name);
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push({
        id,
        label: model.name,
        description: costDescription(model),
        efforts: [],
        free: true,
        dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
      });
    }
    return rows;
  }

  modelsChecked(): boolean {
    return this.checked;
  }

  /**
   * Read the menu out of Freebuff's own CLI: open it in a fresh run, arrow through every row,
   * and keep what it showed. Never throws; a failed read keeps the last list.
   */
  async refreshModels(opts: RefreshModelsOptions = {}): Promise<void> {
    if (
      opts.maxAgeMs !== undefined &&
      this.menu.length > 0 &&
      Date.now() - this.menuAt < opts.maxAgeMs &&
      freebuffCliVersion(this.options.cli?.home ?? freebuffCliHome()) === this.menuVersion
    )
      return;
    this.reading ??= this.readMenuOnce().finally(() => {
      this.reading = undefined;
    });
    await this.reading;
  }

  private menuVersion: string | null = null;

  private async readMenuOnce(): Promise<void> {
    const pty = this.options.pty?.();
    const exe = this.cliPath();
    if (!pty || !exe) return;
    this.checked = true;
    const abort = new AbortController();
    const cli = new FreebuffCli(
      pty,
      exe,
      listingDir(),
      undefined,
      this.options.cliTimings ?? FREEBUFF_CLI_TIMINGS,
    );
    try {
      if (!(await cli.waitReady(abort.signal))) return;
      const models = await cli.readMenu(abort.signal);
      if (cli.selectedAtOpen) this.selected = modelIdForName(cli.selectedAtOpen);
      if (models && models.length > 0) {
        this.menu = models;
        this.menuAt = Date.now();
        this.menuVersion = freebuffCliVersion(this.options.cli?.home ?? freebuffCliHome());
        for (const listener of this.listeners) listener();
      }
    } finally {
      abort.abort();
      cli.stop();
    }
  }

  /** The model Freebuff's menu showed as selected in its last read, if one was read. */
  selectedModel(): string | undefined {
    return this.selected;
  }

  onModelsChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    const root = this.options.root ?? join(homedir(), ".config", "freebuff-desktop");
    const timings = { ...FREEBUFF_TIMINGS, ...this.options.timings };
    const automatic = opts.env?.[AUTOMATIC_SEND_ENV] === "1" ? this.automatic() : undefined;
    return new FreebuffSession(opts, root, timings, automatic, () => this.selected);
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
