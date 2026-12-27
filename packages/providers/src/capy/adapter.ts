import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import { type ProviderAdapter, type ProviderSession, ProviderSessionError } from "../adapter";
import { CapyClient } from "./client";
import { capyModels } from "./models";
import { CapySession } from "./session";

export const CAPY_PROVIDER_ID = "capy";
export const CAPY_DISPLAY_NAME = "Capy";

/**
 * Capy runs threads on the user's own computer, paired once with its helper (`capy dock`), and
 * takes them through its API. The API token is kept in the OS keychain and reaches a session
 * through its environment only.
 */
const CAPABILITIES: ProviderCapabilities = {
  resume: true,
  steer: false,
  interrupt: true,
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

export interface CapyAdapterOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Where Capy's helper keeps its files (default `~/.capy`). */
  home?: string;
  /** This computer's id in Capy. */
  deviceId?: string;
}

export class CapyAdapter implements ProviderAdapter {
  readonly id = CAPY_PROVIDER_ID;
  readonly displayName = CAPY_DISPLAY_NAME;

  constructor(private readonly options: CapyAdapterOptions = {}) {}

  async detect(): Promise<ProviderStatus> {
    const exe = process.platform === "win32" ? "capy.exe" : "capy";
    const helper = join(this.home(), "dock-install", "current", "bin", exe);
    const installed = existsSync(helper);
    return {
      providerId: this.id,
      installed,
      version: null,
      executablePath: installed ? helper : null,
      // Only the server can read the keychain, so a missing token shows when a chat starts.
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
    return capyModels();
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    const token = opts.env?.CAPY_API_KEY;
    if (!token)
      throw new ProviderSessionError(
        "not_logged_in",
        "Add your Capy API token in Settings → Free agents.",
        "auth",
      );
    const deviceId = this.options.deviceId;
    if (!deviceId)
      throw new ProviderSessionError(
        "no_device",
        "This computer isn't paired with Capy. Run `capy dock` once and approve it.",
        "setup",
      );
    const client = new CapyClient({
      token,
      ...(this.options.baseUrl ? { baseUrl: this.options.baseUrl } : {}),
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    });
    return new CapySession(opts, client, deviceId);
  }

  private home(): string {
    return this.options.home ?? join(homedir(), ".capy");
  }
}
