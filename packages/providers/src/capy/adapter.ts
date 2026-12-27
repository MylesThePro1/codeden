import { existsSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import {
  CAPY_PROVIDER_ID,
  type ModelInfo,
  type ProviderCapabilities,
  type ProviderStatus,
  type SessionOptions,
} from "@codeden/contracts";
import { type ProviderAdapter, type ProviderSession, ProviderSessionError } from "../adapter";
import { CapyApiError, CapyClient, type CapyDock, CapyUnauthorizedError } from "./client";
import { capyModels } from "./models";
import { CapySession } from "./session";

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
  /** What this computer is called in Capy (default: its host name). */
  computerName?: string;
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
    const client = new CapyClient({
      token,
      ...(this.options.baseUrl ? { baseUrl: this.options.baseUrl } : {}),
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    });
    // A resumed thread keeps its computer; only a new one has to be placed on this one.
    const deviceId = opts.resumeToken ? "" : await this.thisComputer(client);
    return new CapySession(opts, client, deviceId);
  }

  /**
   * This computer's id among the ones paired with Capy, found by name. Never another one: work
   * must not start on a computer the user didn't choose.
   */
  private async thisComputer(client: CapyClient): Promise<string> {
    const name = this.options.computerName ?? hostname();
    const paired = await client.listDocks().catch((error: unknown) => {
      throw pairingError(error);
    });
    const mine = paired.filter((d) => d.name.trim().toLowerCase() === name.trim().toLowerCase());
    const dock = mine.find((d) => d.online) ?? mine[0];
    if (!dock) throw notPaired(name, paired);
    if (!dock.online)
      throw new ProviderSessionError(
        "device_offline",
        "Capy's helper isn't running on this computer. Run `capy dock` and try again.",
        "setup",
      );
    return dock.id;
  }

  private home(): string {
    return this.options.home ?? join(homedir(), ".capy");
  }
}

function notPaired(name: string, paired: readonly CapyDock[]): ProviderSessionError {
  const others = paired.map((d) => d.name).join(", ");
  return new ProviderSessionError(
    "no_device",
    others
      ? `Capy has no computer named ${name}, only ${others}. Name this one ${name} in Capy's device settings.`
      : `This computer isn't paired with Capy. Run \`capy dock\` once, approve it and name it ${name}.`,
    "setup",
  );
}

function pairingError(error: unknown): unknown {
  if (error instanceof CapyUnauthorizedError)
    return new ProviderSessionError(
      "not_logged_in",
      "Capy refused the API token. Save a new one in Settings → Free agents.",
      "auth",
    );
  if (error instanceof CapyApiError)
    return new ProviderSessionError(
      "devices_unavailable",
      `Capy didn't list your computers (${error.status}). Try again.`,
      "setup",
    );
  return error;
}
