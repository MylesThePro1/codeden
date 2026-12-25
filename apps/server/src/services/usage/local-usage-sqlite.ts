import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CodeDenLink, Turn } from "./local-usage-turns";

/** Names freecode's model ids are shown under. */
const FREECODE_MODELS: Record<string, string> = {
  free: "DeepSeek V4.1 Flash",
  "gemini-neon": "Gemini Helium",
  "muse-ember": "Muse Ember",
};

/** Read-only, so the app keeps writing while CodeDen reads. */
function openReadOnly(file: string): DatabaseSync {
  return new DatabaseSync(file, { readOnly: true, timeout: 200 });
}

/** Turns of freecode's chats: each completed assistant message in its session's SQLite file. */
export function readFreecode(
  file: string,
  codeden: CodeDenLink,
  names: Record<string, string>,
): Turn[] {
  const db = openReadOnly(file);
  try {
    const folders = new Map<string, string>();
    try {
      for (const s of db.prepare("select id, directory, title from session_v2").all()) {
        const folder = basename(String(s.directory ?? ""));
        folders.set(String(s.id), String(s.title || folder || "chat"));
      }
    } catch {
      // A layout without these names still has its turns.
    }
    const linked = codeden.sessions();
    const turns: Turn[] = [];
    const messages = db
      .prepare("select id, session_id, data from session_message where type = 'assistant'")
      .all();
    for (const row of messages) {
      const d = JSON.parse(String(row.data)) as FreecodeMessage;
      const tokens = d.tokens;
      const completed = d.time?.completed ?? 0;
      if (!tokens || !completed || !d.model?.id) continue;
      const token = String(row.session_id);
      const mapped = linked.get(token);
      const turnId = `freecode:${String(row.id)}`;
      if (mapped && codeden.hasTurn(mapped.sessionId, turnId)) continue;
      const sessionId = mapped?.sessionId ?? `freecode:${token}`;
      if (!mapped) names[sessionId] = `freecode: ${folders.get(token) ?? token.slice(0, 8)}`;
      turns.push({
        sessionId,
        projectId: mapped?.projectId ?? null,
        provider: "freecode",
        model: FREECODE_MODELS[d.model.id] ?? d.model.id,
        ts: new Date(completed).toISOString(),
        input: count(tokens.input),
        output: count(tokens.output),
        reasoning: count(tokens.reasoning),
        cacheRead: count(tokens.cache?.read),
        cacheWrite: count(tokens.cache?.write),
        costUsd: 0,
      });
    }
    return turns;
  } finally {
    db.close();
  }
}

/** Turns of DeepAI Code's threads, from its state database. */
export function readDeepai(
  file: string,
  codeden: CodeDenLink,
  names: Record<string, string>,
): Turn[] {
  const db = openReadOnly(file);
  try {
    const titles = new Map<string, string>();
    for (const t of db
      .prepare("select thread_id, title from orchestration_v2_projection_threads")
      .all()) {
      titles.set(String(t.thread_id), String(t.title || ""));
    }
    const linked = codeden.sessions();
    const turns: Turn[] = [];
    const rows = db
      .prepare(
        `select t.provider_turn_id as id, t.thread_id as thread, t.started_at as started,
           t.payload_json as payload,
           (select s.model from orchestration_v2_projection_provider_sessions s
              where s.thread_id = t.thread_id order by s.updated_at desc limit 1) as model
         from orchestration_v2_projection_provider_turns t
         where t.payload_json like '%turnTokenUsage%'`,
      )
      .all();
    for (const row of rows) {
      const usage = (JSON.parse(String(row.payload)) as DeepaiPayload).turnTokenUsage;
      const ts = Date.parse(String(row.started));
      if (!usage || Number.isNaN(ts)) continue;
      const thread = String(row.thread);
      const mapped = linked.get(thread);
      if (mapped && codeden.hasTurn(mapped.sessionId, `deepai:${String(row.id)}`)) continue;
      const sessionId = mapped?.sessionId ?? `deepai:${thread}`;
      if (!mapped) names[sessionId] = `DeepAI Code: ${titles.get(thread) || thread.slice(0, 8)}`;
      const cached = count(usage.cachedInputTokens);
      turns.push({
        sessionId,
        projectId: mapped?.projectId ?? null,
        provider: "deepai",
        model: row.model ? String(row.model) : "deepai",
        ts: new Date(ts).toISOString(),
        // The provider's input count includes the cached part, which has its own count.
        input: Math.max(0, count(usage.inputTokens) - cached),
        output: count(usage.outputTokens),
        reasoning: 0,
        cacheRead: cached,
        cacheWrite: count(usage.cacheCreationTokens),
        costUsd: 0,
      });
    }
    return turns;
  } finally {
    db.close();
  }
}

interface FreecodeMessage {
  time?: { completed?: number };
  model?: { id?: string };
  tokens?: {
    input?: unknown;
    output?: unknown;
    reasoning?: unknown;
    cache?: { read?: unknown; write?: unknown };
  };
}

interface DeepaiPayload {
  turnTokenUsage?: {
    inputTokens?: unknown;
    cachedInputTokens?: unknown;
    cacheCreationTokens?: unknown;
    outputTokens?: unknown;
  };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
