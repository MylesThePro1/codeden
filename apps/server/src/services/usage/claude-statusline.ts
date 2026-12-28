import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RateLimitWindow } from "@codeden/contracts";
import { windowLabel } from "./alerts";

/** Where Claude Code's status line command leaves its reading, in the CodeDen home. */
export const CLAUDE_LIMITS_FILE = "claude-limits.json";
/** CodeDen's status line command for Claude Code, generated in the CodeDen home. */
export const CLAUDE_STATUSLINE_SCRIPT = "claude-statusline.mjs";

/** The status line windows Claude Code reports, by its `rate_limits` key. */
const WINDOW_KEYS: Record<string, string> = {
  five_hour: "5h",
  seven_day: "weekly",
  seven_day_opus: "weekly-opus",
  seven_day_sonnet: "weekly-sonnet",
};

/** A reading with no reset time is kept as fresh for this long. */
const MAX_AGE_MS = 24 * 3_600_000;

/** A reset time as an ISO timestamp rounded to the minute, or null when absent or invalid. */
function toMinuteIso(value: unknown): string | null {
  let ms: number | undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    ms = value >= 1e12 ? value : value * 1000;
  } else if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) ms = parsed;
  }
  return ms === undefined ? null : new Date(Math.round(ms / 60_000) * 60_000).toISOString();
}

/**
 * Claude's rate limit windows from the status line reading file. The reading keeps the time
 * it was taken; it is stale once its reset time has passed (or, without a reset time, after
 * a day). Empty when there is no file or it cannot be read.
 */
export function readClaudeLimits(file: string, now: number): RateLimitWindow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  return claudeLimitsWindows(parsed, now);
}

/** Rate limit windows from a stored status line reading, validated field by field. */
export function claudeLimitsWindows(data: unknown, now: number): RateLimitWindow[] {
  if (!data || typeof data !== "object") return [];
  const { observedAt, windows } = data as { observedAt?: unknown; windows?: unknown };
  if (typeof observedAt !== "string" || Number.isNaN(Date.parse(observedAt))) return [];
  if (!Array.isArray(windows)) return [];
  const observedMs = Date.parse(observedAt);
  const out: RateLimitWindow[] = [];
  const seen = new Set<string>();
  for (const entry of windows) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const id = typeof e.id === "string" ? e.id : undefined;
    if (!id || !Object.values(WINDOW_KEYS).includes(id) || seen.has(id)) continue;
    const percent = e.usedPercent;
    if (typeof percent !== "number" || !Number.isFinite(percent)) continue;
    const usedPercent = Math.min(100, Math.max(0, Math.round(percent * 10) / 10));
    const resetsAt = e.resetsAt === null ? null : toMinuteIso(e.resetsAt);
    const stale = resetsAt
      ? Date.parse(resetsAt) <= now
      : !Number.isFinite(observedMs) || now - observedMs > MAX_AGE_MS;
    seen.add(id);
    out.push({
      provider: "claude",
      windowId: id,
      label: windowLabel(id),
      status: usedPercent >= 100 ? "limited" : "ok",
      usedPercent,
      usedPercentAt: observedAt,
      resetsAt,
      observedAt,
      stale,
    });
  }
  return out;
}

/** Where the status line script lives in a CodeDen home. */
export function claudeStatuslineScript(home: string): string {
  return join(home, CLAUDE_STATUSLINE_SCRIPT);
}

/** The command to add to Claude Code's `statusLine` setting. */
export function claudeStatuslineCommand(home: string): string {
  return `node "${claudeStatuslineScript(home)}"`;
}

/** Write the status line command into the CodeDen home, when it is missing or changed. */
export function ensureClaudeStatuslineScript(home: string): void {
  const path = claudeStatuslineScript(home);
  try {
    if (existsSync(path) && readFileSync(path, "utf8") === CLAUDE_STATUSLINE_SOURCE) return;
    writeFileSync(path, CLAUDE_STATUSLINE_SOURCE, "utf8");
  } catch {
    // A home we cannot write to simply has no status line command to offer.
  }
}

/**
 * The self-contained script Claude Code runs as its status line command. It records the
 * `rate_limits` from its stdin into `claude-limits.json` beside it and prints a short line;
 * it reads no login token, calls no endpoint and runs no turn.
 */
export const CLAUDE_STATUSLINE_SOURCE = `#!/usr/bin/env node
// CodeDen's Claude Code status line command: saves Claude's rate limits for CodeDen's
// Subscription limits and prints them. Add to ~/.claude/settings.json:
//   "statusLine": { "type": "command", "command": "node \\"<this file>\\"" }
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WINDOWS = {
  five_hour: "5h",
  seven_day: "weekly",
  seven_day_opus: "weekly-opus",
  seven_day_sonnet: "weekly-sonnet",
};
const LABELS = {
  "5h": "5h",
  weekly: "Weekly",
  "weekly-opus": "Weekly (Opus)",
  "weekly-sonnet": "Weekly (Sonnet)",
};

function iso(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value >= 1e12 ? value : value * 1000;
    return new Date(Math.round(ms / 60000) * 60000).toISOString();
  }
  if (typeof value === "string" && value) {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return new Date(Math.round(ms / 60000) * 60000).toISOString();
  }
  return null;
}

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
let input;
try {
  input = JSON.parse(raw);
} catch {
  process.exit(0);
}
const limits = input && input.rate_limits;
if (!limits || typeof limits !== "object") process.exit(0);
const windows = [];
for (const [key, id] of Object.entries(WINDOWS)) {
  const entry = limits[key];
  if (!entry || typeof entry !== "object") continue;
  const pct =
    typeof entry.used_percentage === "number"
      ? entry.used_percentage
      : typeof entry.utilization === "number"
        ? entry.utilization
        : null;
  if (pct === null || !Number.isFinite(pct)) continue;
  const usedPercent = Math.min(100, Math.max(0, Math.round(pct * 10) / 10));
  windows.push({
    id,
    usedPercent,
    resetsAt: iso(entry.resets_at),
    status: usedPercent >= 100 ? "limited" : "ok",
  });
}
if (windows.length === 0) process.exit(0);
const file = join(dirname(fileURLToPath(import.meta.url)), "claude-limits.json");
try {
  writeFileSync(file, JSON.stringify({ observedAt: new Date().toISOString(), windows }));
} catch {}
process.stdout.write(
  windows.map((w) => (LABELS[w.id] || w.id) + " " + Math.round(w.usedPercent) + "%").join(" · "),
);
`;
