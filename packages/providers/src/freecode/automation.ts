import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { freecodeStartPrompt } from "@codeden/contracts";

/**
 * freecode's own scheduled-automation feature, used to keep a listening chat alive with no
 * human step. An automation that fires a prompt runs through freecode's gateway exactly like a
 * normal chat, so its ads, usage counting and limits all still apply — unlike talking to the
 * local engine directly, which the gateway refuses. This is "automation through a supported
 * feature", which freecode's terms allow; it never blocks ads or evades limits.
 *
 * The local engine's address and password live in freecode's own state file and exist only
 * while the app is running. We read them but never log them.
 */

const SERVICE_JSON = ["native", "desktop", "state", "opencode", "service.json"] as const;
/** How often the automation re-sends the listen prompt (also restarts a chat that died). */
const EVERY = "8 minutes";
/** CodeDen model id -> the freecode engine model it runs on. Only ids we have confirmed. */
const ENGINE_MODEL: Record<string, { id: string; providerID: string }> = {
  deepseek: { id: "free", providerID: "freecode" },
};

interface Service {
  url: string;
  password: string;
}

async function readService(freecodeHome: string): Promise<Service | null> {
  const raw = await readFile(join(freecodeHome, ...SERVICE_JSON), "utf8").catch(() => null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Service>;
    return parsed.url && parsed.password ? { url: parsed.url, password: parsed.password } : null;
  } catch {
    return null;
  }
}

/** Drives freecode's local engine over its authenticated loopback API. */
export class FreecodeAutomation {
  private readonly home: string;
  /** Where an idle listener chat sits; each job still names its own working folder. */
  private readonly directory: string;

  constructor(options: { home?: string; directory?: string } = {}) {
    this.home = options.home ?? join(homedir(), ".freecode");
    this.directory = options.directory ?? homedir();
  }

  private async request(service: Service, method: string, path: string, body?: unknown) {
    const auth = Buffer.from(`opencode:${service.password}`).toString("base64");
    const response = await fetch(service.url + path, {
      method,
      headers: {
        Authorization: `Basic ${auth}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { ok: response.ok, status: response.status, json };
  }

  private automationName(modelId: string): string {
    return `codeden-listen-${modelId}`;
  }

  /**
   * Make sure a scheduled automation exists that keeps a chat listening for `modelId`. Safe to
   * call repeatedly: it does nothing if the app is closed, the model is not one we can start, or
   * the automation is already there. Never throws — returns whether a new automation was created.
   */
  async ensureListener(modelId: string): Promise<boolean> {
    const model = ENGINE_MODEL[modelId];
    if (!model) return false;
    const service = await readService(this.home);
    if (!service) return false;
    try {
      const name = this.automationName(modelId);
      const existing = await this.request(service, "GET", "/api/experimental/automation");
      if (existing.ok) {
        const list = ((existing.json as { data?: unknown[] })?.data ?? []) as {
          name?: string;
          status?: string;
        }[];
        if (list.some((a) => a.name === name && a.status !== "done")) return false;
      }
      const session = await this.request(service, "POST", "/api/session", {
        title: `CodeDen listener (${modelId})`,
        directory: this.directory,
      });
      const sessionId = (session.json as { data?: { id?: string } })?.data?.id;
      if (!session.ok || !sessionId) return false;
      await this.request(service, "POST", `/api/session/${sessionId}/model`, { model });
      const created = await this.request(service, "POST", "/api/experimental/automation", {
        name,
        sessionID: sessionId,
        trigger: { type: "every", every: EVERY },
        action: {
          type: "prompt",
          prompt: `${freecodeStartPrompt(modelId)} If you are already listening, just continue.`,
          to: { session: sessionId },
        },
      });
      const automationId = (created.json as { data?: { id?: string } })?.data?.id;
      if (!created.ok || !automationId) return false;
      // Fire it once now instead of waiting for the first interval.
      await this.request(service, "POST", `/api/experimental/automation/${automationId}/run`, {});
      return true;
    } catch {
      return false;
    }
  }
}
