import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentEvent, agentEventToNewEvent, type Usage } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { UsageService } from "../src/services/usage/usage-service";
import { sampleSession } from "./helpers";

const M = 1_000_000;
const NOW = Date.parse("2026-12-27T22:40:00.000Z");

let dir: string;
let database: Database;
let store: EventStore;
let usage: UsageService;
let emit: (...events: AgentEvent[]) => void;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-opencode-go-limits-"));
  writeFileSync(join(dir, "usage-settings.json"), JSON.stringify({ timezone: "UTC" }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T00:00:00.000Z"));
  database = openDatabase(":memory:");
  store = new EventStore(database.db);
  const session = {
    ...sampleSession,
    provider: "opencode",
    model: "opencode-go/deepseek-v4.1-flash",
  };
  store.append([{ type: "session.created", sessionId: "s1", payload: { session } }]);
  usage = new UsageService({
    db: database.db,
    store,
    settingsFile: join(dir, "usage-settings.json"),
  });
  emit = (...events) => {
    store.append(events.map((e) => agentEventToNewEvent("s1", e)));
  };
  emit({ type: "thread.started", thread: { id: "t" } });
});

afterEach(() => {
  usage.stop();
  database.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function reportAt(at: string, turnId: string, report: Usage): void {
  vi.setSystemTime(new Date(at));
  emit({ type: "turn.started", threadId: "t", turnId });
  emit({ type: "usage.updated", threadId: "t", turnId, usage: report });
}

describe("OpenCode Go estimated limit readings", () => {
  it("adds them beside provider-reported windows, labelled as CodeDen's estimate", async () => {
    database.client
      .prepare(
        `INSERT INTO rate_limit_windows (provider, window_id, status, used_percent,
          used_percent_at, resets_at, observed_at, session_id)
          VALUES ('claude', '5h', 'ok', 42, ?, ?, ?, 's1')`,
      )
      .run(
        new Date(NOW).toISOString(),
        new Date(NOW + 2 * 3_600_000).toISOString(),
        new Date(NOW).toISOString(),
      );
    reportAt("2026-12-27T22:10:00.000Z", "u1", { inputTokens: M, outputTokens: M, costUsd: 12 });
    reportAt("2026-12-26T22:40:00.000Z", "u2", { inputTokens: M, outputTokens: M, costUsd: 30 });
    reportAt("2026-12-16T12:00:00.000Z", "u3", { inputTokens: M, outputTokens: M, costUsd: 45 });
    vi.setSystemTime(NOW);

    const limits = await usage.limits();
    const claude = limits.windows.find((w) => w.provider === "claude");
    expect(claude).toMatchObject({ windowId: "5h", usedPercent: 42 });
    expect(claude?.estimated).toBeUndefined();

    const go = Object.fromEntries(
      limits.windows.filter((w) => w.provider === "opencode-go").map((w) => [w.windowId, w]),
    );
    expect(Object.keys(go).sort()).toEqual(["5h", "monthly", "weekly"]);
    expect(go["5h"]).toMatchObject({
      label: "5-hour window",
      status: "ok",
      usedPercent: 30,
      usedPercentAt: new Date(NOW).toISOString(),
      resetsAt: "2026-12-28T03:10:00.000Z",
      observedAt: new Date(NOW).toISOString(),
      stale: false,
      estimated: true,
    });
    expect(go.weekly).toMatchObject({
      label: "Weekly",
      usedPercent: 42,
      resetsAt: "2027-01-03T22:10:00.000Z",
      estimated: true,
    });
    expect(go.monthly).toMatchObject({
      label: "Monthly",
      usedPercent: 43.5,
      resetsAt: "2027-01-11T00:00:00.000Z",
      estimated: true,
    });
  });

  it("does not invent a reading from token-priced turns without a reported cost", async () => {
    reportAt("2026-12-27T22:10:00.000Z", "u1", { inputTokens: M, outputTokens: M });
    vi.setSystemTime(NOW);
    expect((await usage.limits()).windows).toEqual([]);
  });
});
