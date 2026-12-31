import type { LedgerRow } from "./aggregate";

/**
 * CodeDen's own sessions: a turn of another app that CodeDen started is ledgered from that
 * app's own records, so local usage never imports it — only sessions CodeDen did not start.
 */
export interface CodeDenLink {
  /** Sessions by resume token: the id the other app keeps its own chat under. */
  sessions(): Map<string, { sessionId: string; projectId: string | null }>;
}

/** One turn of another app, with the tokens it used and the cost it reported. */
export interface Turn {
  sessionId: string;
  projectId: string | null;
  provider: string;
  model: string;
  /** ISO time the turn ran. */
  ts: string;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number | null;
}

const HOUR_MS = 3_600_000;

/** One ledger row per session, hour and model: a session's turns of an hour add up. */
export function groupTurns(turns: Turn[]): LedgerRow[] {
  const rows = new Map<string, LedgerRow>();
  for (const t of turns) {
    const hour = new Date(Math.floor(Date.parse(t.ts) / HOUR_MS) * HOUR_MS).toISOString();
    const key = `${t.sessionId}\n${hour}\n${t.provider}\n${t.model}`;
    const row = rows.get(key);
    if (row) {
      row.inputTokens += t.input;
      row.outputTokens += t.output;
      row.cacheReadTokens += t.cacheRead;
      row.cacheWriteTokens += t.cacheWrite;
      row.reasoningTokens += t.reasoning;
      if (row.reportedCostUsd !== null && t.costUsd !== null) row.reportedCostUsd += t.costUsd;
      continue;
    }
    rows.set(key, {
      sessionId: t.sessionId,
      turnId: `${hour}|${t.model}`,
      projectId: t.projectId,
      provider: t.provider,
      model: t.model,
      role: "agent",
      source: "user",
      automationId: null,
      kind: "work",
      inputTokens: t.input,
      outputTokens: t.output,
      cacheReadTokens: t.cacheRead,
      cacheWriteTokens: t.cacheWrite,
      reasoningTokens: t.reasoning,
      tokensEstimated: false,
      reportedCostUsd: t.costUsd,
      ts: hour,
    });
  }
  return [...rows.values()];
}
