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
import type { ProviderAdapter, ProviderSession } from "../adapter";
import { FREEBUFF_TIMINGS, FreebuffSession, type FreebuffTimings } from "./session";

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
}

/**
 * The Freebuff desktop app. A person sends each message there (its rules ban scripted use), so
 * this never opens, controls or writes to it: it shows what to send and reads the answer.
 */
export class FreebuffAdapter implements ProviderAdapter {
  readonly id = FREEBUFF_PROVIDER_ID;
  readonly displayName = "Freebuff";

  constructor(private readonly options: FreebuffAdapterOptions = {}) {}

  async detect(): Promise<ProviderStatus> {
    const app = this.app();
    const installed = app !== null && existsSync(app);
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
        label: "Freebuff (you press send)",
        efforts: [],
        isDefault: true,
        free: true,
        dataPolicy: UNKNOWN_MODEL_DATA_POLICY,
      },
    ];
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    const root = this.options.root ?? join(homedir(), ".config", "freebuff-desktop");
    return new FreebuffSession(opts, root, { ...FREEBUFF_TIMINGS, ...this.options.timings });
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
