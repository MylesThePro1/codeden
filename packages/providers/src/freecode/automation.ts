import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { freecodeStartPrompt } from "@codeden/contracts";

/**
 * freecode's own scheduled automations, used to start and restart the chat that listens to
 * CodeDen. The prompt runs in a freecode chat with freecode's model, never through a provider
 * directly.
 *
 * The local engine's address and password live in freecode's own state file and exist only
 * while the app is running. We read them but never log them.
 */

const SERVICE_JSON = ["native", "desktop", "state", "opencode", "service.json"] as const;
/**
 * How often the automation re-sends the listen prompt, to restart a chat that died. A living chat
 * wakes by itself when a message comes, and every prompt uses the free allowance.
 */
const EVERY = "1 hour";
/** What the app itself stores for its "Full access" choice. */
const FULL_ACCESS = [{ action: "*", resource: "*", effect: "allow" }];
/** CodeDen model id -> the freecode engine model it runs on. Only ids we have confirmed. */
const ENGINE_MODEL: Record<string, { id: string; providerID: string }> = {
  deepseek: { id: "free", providerID: "freecode" },
  helium: { id: "gemini-neon", providerID: "freecode" },
};

/** The models whose chat CodeDen starts itself, one chat each. */
export const AUTO_LISTEN_MODELS: readonly string[] = Object.keys(ENGINE_MODEL);
/**
 * Model replies over all of the app's chats. freecode gives DeepSeek a daily allowance and Gemini
 * a weekly one but publishes no numbers, and automation has to stay within them: these are
 * estimates kept below it, from the share its usage page showed for a known number of replies.
 */
const REPLY_CAPS: Record<string, { max: number; days: number }> = {
  deepseek: { max: 30_000, days: 1 },
  helium: { max: 900, days: 7 },
};

/** Why `modelId` takes no more messages for now, or null. An unreadable count blocks nothing. */
export function replyCapReached(
  database: string,
  modelId: string,
  now = new Date(),
): string | null {
  const cap = REPLY_CAPS[modelId];
  const engine = ENGINE_MODEL[modelId];
  if (!cap || !engine) return null;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(database, { readOnly: true, timeout: 500 });
    const since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - cap.days + 1);
    const row = db
      .prepare(
        `select count(*) as n from session_message
         where type = 'assistant' and time_created >= ? and data ->> '$.model.id' = ?`,
      )
      .get(since.getTime(), engine.id);
    return Number(row?.n) >= cap.max
      ? `CodeDen's limit for this freecode model is reached: ${cap.max} replies ${cap.days === 1 ? "a day" : `in ${cap.days} days`}. Use another model until older replies drop out.`
      : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

interface Automation {
  id: string;
  name?: string;
  status?: string;
  sessionID?: string;
}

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
  private readonly starting = new Map<string, Promise<boolean>>();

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

  private active(json: unknown, name: string): Automation | undefined {
    const list = ((json as { data?: unknown[] })?.data ?? []) as Automation[];
    return list.find((a) => a.name === name && a.status !== "done");
  }

  /**
   * Give the listening chat CodeDen started the app's "Full access", so it doesn't stop to ask for
   * each command. Only for a session the user runs without approvals. Never touches a chat the user
   * started. Never throws; returns whether the chat has it now.
   */
  async allowAll(modelId: string): Promise<boolean> {
    const service = await readService(this.home);
    if (!service) return false;
    try {
      const found = await this.request(service, "GET", "/api/experimental/automation");
      const chat = this.active(found.json, this.automationName(modelId))?.sessionID;
      if (!found.ok || !chat) return false;
      const path = `/api/session/${chat}`;
      const changed = await this.request(service, "PATCH", path, { permissions: FULL_ACCESS });
      if (!changed.ok) return false;
      // The new rule doesn't answer what the chat already asked.
      const asked = await this.request(service, "GET", `${path}/permission`);
      for (const { id } of (asked.json as { data?: { id: string }[] })?.data ?? []) {
        await this.request(service, "POST", `${path}/permission/${id}/reply`, { decision: "once" });
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Make sure a scheduled automation exists that keeps a chat listening for `modelId`. Safe to
   * call repeatedly: it does nothing if the app is closed, the model is not one we can start, or
   * the automation is already there. Never throws — returns whether a new automation was created.
   */
  ensureListener(modelId: string): Promise<boolean> {
    // Two checks at once would each see no automation and start a chat.
    let run = this.starting.get(modelId);
    if (!run) {
      run = this.start(modelId).finally(() => this.starting.delete(modelId));
      this.starting.set(modelId, run);
    }
    return run;
  }

  private async start(modelId: string): Promise<boolean> {
    const model = ENGINE_MODEL[modelId];
    if (!model) return false;
    const service = await readService(this.home);
    if (!service) return false;
    try {
      const name = this.automationName(modelId);
      const existing = await this.request(service, "GET", "/api/experimental/automation");
      if (existing.ok) {
        if (this.active(existing.json, name)) return false;
      }
      const session = await this.request(service, "POST", "/api/session", {
        title: `CodeDen listener (${modelId})`,
        location: { directory: this.directory },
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
