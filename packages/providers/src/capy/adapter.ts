import type {
  ModelInfo,
  ProviderCapabilities,
  ProviderIssue,
  ProviderStatus,
  SessionOptions,
} from "@codeden/contracts";
import { type ProviderAdapter, type ProviderSession, ProviderSessionError } from "../adapter";
import { CapyClient } from "./client";
import { capyFallbackModels, capyModelsFromList } from "./models";
import { CapySession } from "./session";

export const CAPY_PROVIDER_ID = "capy";
export const CAPY_DISPLAY_NAME = "Capy";

/**
 * Capy has no CLI and no process per session: it runs on a paired device through its API, and
 * the only credential is the Capy API token from Settings. A device has to be paired first
 * (`capy dock`).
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
  token?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  deviceId?: string;
}

interface StatusOptions {
  loggedIn?: boolean;
  issues?: ProviderIssue[];
}

export class CapyAdapter implements ProviderAdapter {
  readonly id = CAPY_PROVIDER_ID;
  readonly displayName = CAPY_DISPLAY_NAME;
  private readonly opts: CapyAdapterOptions;
  private list: ModelInfo[] = capyFallbackModels();
  private readonly listeners = new Set<() => void>();

  constructor(options: CapyAdapterOptions = {}) {
    this.opts = options;
  }

  private token(): string {
    return this.opts.token ?? process.env.CAPY_API_KEY ?? "";
  }

  private client(): CapyClient {
    return new CapyClient({
      token: this.token(),
      ...(this.opts.baseUrl ? { baseUrl: this.opts.baseUrl } : {}),
      ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
    });
  }

  private status(o: StatusOptions = {}): ProviderStatus {
    return {
      providerId: this.id,
      installed: true,
      version: null,
      executablePath: null,
      loggedIn: o.loggedIn ?? false,
      authMethod: null,
      account: null,
      loginExpiresAt: null,
      supported: true,
      issues: o.issues ?? [],
      checkedAt: new Date().toISOString(),
    };
  }

  async detect(): Promise<ProviderStatus> {
    const token = this.token();
    if (!token) {
      return this.status({
        issues: [{ code: "not_logged_in", message: "Set the Capy API token in Settings." }],
      });
    }
    try {
      const docks = await this.client().listDocks();
      if (!docks.some((d) => d.online && d.available)) {
        return this.status({
          issues: [
            { code: "not_logged_in", message: "No paired device. Run `capy dock` to pair one." },
          ],
        });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return this.status({ issues: [{ code: "detect_failed", message: msg }] });
    }
    // The token is set and a device is paired: usable. The model list is the fallback until
    // the model list endpoint answers.
    this.list = capyFallbackModels();
    return this.status({ loggedIn: true });
  }

  capabilities(): ProviderCapabilities {
    return { ...CAPABILITIES };
  }

  models(): ModelInfo[] {
    return this.list;
  }

  async refreshModels(): Promise<void> {
    const token = this.token();
    if (!token) return;
    try {
      const client = this.client();
      const body = await client.listModels();
      const filtered = capyModelsFromList(body.items ?? []);
      if (filtered.length > 0) {
        this.list = filtered;
        for (const l of this.listeners) l();
      }
    } catch {
      // Keep the fallback list.
    }
  }

  onModelsChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async openSession(opts: SessionOptions): Promise<ProviderSession> {
    const token = this.token();
    if (!token) {
      throw new ProviderSessionError(
        "not_logged_in",
        "Set the Capy API token in Settings.",
        "auth",
      );
    }
    const client = this.client();
    const docks = await client.listDocks();
    // Threads run on the user's own paired computer (a device), never on a cloud machine.
    const device = docks.find((d) => d.online && d.available);
    if (!device) {
      throw new ProviderSessionError(
        "no_device",
        "No paired device. Run `capy dock` to pair one.",
        "setup",
      );
    }
    const deviceId = this.opts.deviceId ?? device.id;
    return new CapySession(opts, client, deviceId);
  }
}
