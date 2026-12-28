import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { yieldNow } from "./local-usage-scan";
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

/** Messages read before the server may answer other requests. */
const PAGE = 200;

type Row = Record<string, unknown>;

async function* pages(read: (after: string) => Row[]): AsyncGenerator<Row> {
  let after = "";
  for (;;) {
    const rows = read(after);
    yield* rows;
    if (rows.length < PAGE) return;
    after = String(rows.at(-1)?.id);
    await yieldNow();
  }
}

/** Turns of freecode's chats: each completed assistant message in its session's SQLite file. */
export async function readFreecode(
  file: string,
  codeden: CodeDenLink,
  names: Record<string, string>,
): Promise<Turn[]> {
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
    // Only the counts leave the database, never the chat's text.
    const page = db.prepare(
      `select id, session_id, json_object(
           'time', json_extract(data, '$.time'),
           'model', json_extract(data, '$.model'),
           'tokens', json_extract(data, '$.tokens')) as data
         from session_message where type = 'assistant' and id > ? order by id limit ${PAGE}`,
    );
    for await (const row of pages((after) => page.all(after))) {
      const d = JSON.parse(String(row.data)) as FreecodeMessage;
      const tokens = d.tokens;
      const completed = d.time?.completed ?? 0;
      if (!tokens || !completed || !d.model?.id) continue;
      const token = String(row.session_id);
      const mapped = linked.get(token);
      const turnId = `freecode:${String(row.id)}`;
      const at = new Date(completed).toISOString();
      if (
        mapped &&
        (codeden.hasTurn(mapped.sessionId, turnId) || codeden.hasTurnAt?.(mapped.sessionId, at))
      ) {
        continue;
      }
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
      if (
        mapped &&
        (codeden.hasTurn(mapped.sessionId, `deepai:${String(row.id)}`) ||
          codeden.hasTurnAt?.(mapped.sessionId, new Date(ts).toISOString()))
      ) {
        continue;
      }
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
