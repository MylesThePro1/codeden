import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { sessionToRow } from "../src/db/rows";
import { items, sessions } from "../src/db/schema";
import { DiagnosticsService } from "../src/services/diagnostics/diagnostics-service";
import { sampleSession } from "./helpers";

const ts = "2026-12-16T09:00:00.000Z";

describe("DiagnosticsService", () => {
  const dirs: string[] = [];
  const dbs: Database[] = [];
  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function env(): Database {
    const dir = mkdtempSync(join(tmpdir(), "codeden-diagnostics-"));
    const db = openDatabase(join(dir, "codeden.db"));
    dirs.push(dir);
    dbs.push(db);
    return db;
  }

  function addSession(db: Database, id: string, provider: string): void {
    db.db
      .insert(sessions)
      .values(sessionToRow({ ...sampleSession, id, provider }))
      .run();
  }

  function addToolCall(db: Database, id: string, durationMs?: number): void {
    db.db
      .insert(items)
      .values({
        sessionId: "s1",
        id,
        threadId: "t1",
        turnId: "u1",
        position: 0,
        kind: "tool_call",
        status: "completed",
        data: {
          id,
          kind: "tool_call",
          status: "completed",
          toolKind: "command",
          toolName: "Bash",
          command: "ls",
          ...(durationMs === undefined ? {} : { durationMs }),
        },
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
  }

  it("counts sessions by provider and percentiles only over calls with a duration", () => {
    const db = env();
    addSession(db, "s1", "claude");
    addSession(db, "s2", "claude");
    addSession(db, "s3", "codex");
    addToolCall(db, "i1", 100);
    addToolCall(db, "i2", 200);
    addToolCall(db, "i3", 300);
    addToolCall(db, "i4");

    const report = new DiagnosticsService(db.db).report(new Date("2026-12-16T10:00:00.000Z"));

    expect(report.generatedAt).toBe("2026-12-16T10:00:00.000Z");
    expect(report.sessionsByProvider).toEqual([
      { provider: "claude", sessions: 2 },
      { provider: "codex", sessions: 1 },
    ]);
    expect(report.toolLatency).toEqual({
      sampledCalls: 3,
      totalCalls: 4,
      coverage: 0.75,
      p50Ms: 200,
      p90Ms: 300,
      p95Ms: 300,
    });
  });

  it("reports no percentile (not zero) when no call has a duration", () => {
    const db = env();
    addToolCall(db, "i1");
    addToolCall(db, "i2");

    expect(new DiagnosticsService(db.db).report().toolLatency).toEqual({
      sampledCalls: 0,
      totalCalls: 2,
      coverage: 0,
      p50Ms: null,
      p90Ms: null,
      p95Ms: null,
    });
  });
});
