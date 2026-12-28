import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import {
  CLAUDE_LIMITS_FILE,
  claudeLimitsWindows,
  claudeStatuslineScript,
  ensureClaudeStatuslineScript,
} from "../src/services/usage/claude-statusline";
import { UsageService } from "../src/services/usage/usage-service";

const NOW = Date.parse("2026-12-28T10:00:00.000Z");

let dir: string;
const open: Database[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-claude-limits-"));
});
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Claude limits from Claude Code's status line", () => {
  it("marks a reading stale after its reset time has passed", () => {
    const windows = claudeLimitsWindows(
      {
        observedAt: "2026-12-28T09:00:00.000Z",
        windows: [
          { id: "5h", usedPercent: 42, resetsAt: "2026-12-28T09:30:00.000Z" },
          { id: "weekly", usedPercent: 18, resetsAt: "2027-01-04T10:00:00.000Z" },
        ],
      },
      NOW,
    );
    expect(windows).toMatchObject([
      {
        provider: "claude",
        windowId: "5h",
        label: "5-hour window",
        usedPercent: 42,
        observedAt: "2026-12-28T09:00:00.000Z",
        stale: true,
      },
      { provider: "claude", windowId: "weekly", label: "Weekly", usedPercent: 18, stale: false },
    ]);
  });

  it("shows the windows on the limits response even while Claude is off", async () => {
    const database = openDatabase(":memory:");
    open.push(database);
    const store = new EventStore(database.db);
    writeFileSync(
      join(dir, CLAUDE_LIMITS_FILE),
      JSON.stringify({
        observedAt: new Date(NOW - 60_000).toISOString(),
        windows: [
          { id: "5h", usedPercent: 55, resetsAt: new Date(NOW + 3_600_000).toISOString() },
          { id: "weekly", usedPercent: 20, resetsAt: new Date(NOW + 86_400_000).toISOString() },
        ],
      }),
    );
    const usage = new UsageService({
      db: database.db,
      store,
      settingsFile: join(dir, "usage-settings.json"),
      now: () => NOW,
    });
    const limits = await usage.limits();
    expect(limits.windows).toMatchObject([
      { provider: "claude", windowId: "5h", usedPercent: 55, stale: false },
      { provider: "claude", windowId: "weekly", usedPercent: 20, stale: false },
    ]);
    expect(limits.claudeStatusline?.command).toContain("claude-statusline.mjs");
  });

  it("writes the reading from the generated status line command", () => {
    ensureClaudeStatuslineScript(dir);
    const run = spawnSync(process.execPath, [claudeStatuslineScript(dir)], {
      input: JSON.stringify({
        rate_limits: {
          five_hour: { used_percentage: 42, resets_at: 1798465200 },
          seven_day: { used_percentage: 18, resets_at: 1799060000 },
        },
      }),
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("5h 42%");
    expect(run.stdout).toContain("Weekly 18%");
    const saved = JSON.parse(readFileSync(join(dir, CLAUDE_LIMITS_FILE), "utf8"));
    expect(saved.windows).toMatchObject([
      { id: "5h", usedPercent: 42 },
      { id: "weekly", usedPercent: 18 },
    ]);
  });
});
