import { existsSync, readFileSync } from "node:fs";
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
import { AUTOMATIC_SEND_ENV, AUTOMATIC_SEND_PACE, Pacer } from "../util/pacer";
import { CapyApiError, CapyClient, type CapyDock, CapyUnauthorizedError } from "./client";
import { capyHandSentModel, capyModels } from "./models";
import { CAPY_TIMINGS, CapySession } from "./session";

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

  private readonly pacer = new Pacer(AUTOMATIC_SEND_PACE);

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
    const device = () => this.thisComputer(client);
    // A resumed thread keeps its computer, and a person picks it for the ones they send.
    if (!opts.resumeToken && !capyHandSentModel(opts.model)) await device();
    const automatic = opts.env?.[AUTOMATIC_SEND_ENV] === "1" ? this.pacer : undefined;
    return new CapySession(opts, client, device, CAPY_TIMINGS, automatic);
  }

  /**
   * This computer's id in Capy: what its helper wrote down when it was paired, else found by name
   * among the organization's computers, which is all the API lists. Never another one: work must
   * not start on a computer the user didn't choose.
   */
  private async thisComputer(client: CapyClient): Promise<string> {
    const own = this.ownDock();
    if (own) {
      if (own.running) return own.deviceId;
      throw offline();
    }
    const name = this.options.computerName ?? hostname();
    const paired = await client.listDocks().catch((error: unknown) => {
      throw pairingError(error);
    });
    const mine = paired.filter((d) => d.name.trim().toLowerCase() === name.trim().toLowerCase());
    const dock = mine.find((d) => d.online) ?? mine[0];
    if (!dock) throw notPaired(name, paired);
    if (!dock.online) throw offline();
    return dock.id;
  }

  /** What `capy dock` says about itself; its file outlives it, so its process is asked too. */
  private ownDock(): { deviceId: string; running: boolean } | null {
    let status: { deviceId?: unknown; pid?: unknown; state?: unknown } | null;
    try {
      status = JSON.parse(readFileSync(join(this.home(), "dock", "status.json"), "utf8"));
    } catch {
      return null;
    }
    if (typeof status?.deviceId !== "string") return null;
    return {
      deviceId: status.deviceId,
      running: status.state === "connected" && isAlive(status.pid),
    };
  }

  private home(): string {
    return this.options.home ?? join(homedir(), ".capy");
  }
}

function offline(): ProviderSessionError {
  return new ProviderSessionError(
    "device_offline",
    "Capy's helper isn't running on this computer. Run `capy dock` and try again.",
    "setup",
  );
}

function isAlive(pid: unknown): boolean {
  if (typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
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
