import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { openDatabase } from "../src/db/client";
import type { Exec } from "../src/services/exec";
import { removeTree } from "./support/remove-tree";

const TOKEN = "b".repeat(64);
const ITEMS = 500;
const PAYLOAD_BYTES = 96 * 1024;

const fakeExec: Exec = async (command) => ({
  code: null,
  stdout: "",
  stderr: "",
  notFound: true,
  timedOut: false,
  path: command,
});

let home: string;
let server: RunningServer | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-health-"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeTree(home);
});

describe("a large database keeps health responsive (#640)", () => {
  it("answers /api/health quickly while the search backfill catches up", async () => {
    const userHome = join(home, "user");
    mkdirSync(join(userHome, "work", "app"), { recursive: true });
    const dataDir = join(home, "data");
    mkdirSync(dataDir, { recursive: true });
    const seeded = openDatabase(join(dataDir, "codeden.db"));
    try {
      const insert = seeded.db.$client.prepare(
        `INSERT INTO items (session_id, id, thread_id, turn_id, position, kind, status, data, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const output = "x".repeat(PAYLOAD_BYTES);
      seeded.db.$client.exec("BEGIN");
      for (let n = 0; n < ITEMS; n++) {
        const data = JSON.stringify({
          id: `i${n}`,
          kind: "tool_call",
          status: "completed",
          toolKind: "command",
          title: `command ${n}`,
          command: `echo ${n}`,
          output: { text: output, truncated: false },
        });
        insert.run(
          "seeded",
          `i${n}`,
          "t1",
          "u1",
          n,
          "tool_call",
          "completed",
          data,
          "2026-10-01T00:00:00.000Z",
          "2026-10-01T00:00:00.000Z",
        );
      }
      seeded.db.$client.exec("COMMIT");
    } finally {
      seeded.close();
    }

    server = await startServer({
      port: 0,
      dataDir,
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      exec: fakeExec,
      userHome,
      sessionArchive: { initialDelayMs: 60_000 },
    });

    const indexed = () => {
      const row = server?.database.db.$client
        .prepare("SELECT count(*) AS n FROM item_search")
        .get() as unknown as { n: number } | undefined;
      return row?.n ?? 0;
    };
    const started = Date.now();
    let maxMs = 0;
    let checks = 0;
    while (Date.now() - started < 15_000) {
      const at = performance.now();
      const res = await fetch(`${server.url}/api/health`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      maxMs = Math.max(maxMs, performance.now() - at);
      expect(res.status).toBe(200);
      checks++;
      if (indexed() >= ITEMS) break;
    }
    expect(indexed()).toBe(ITEMS);
    expect(checks).toBeGreaterThan(0);
    // Without yielding, a catch-up batch would hold health for seconds on this database.
    expect(maxMs).toBeLessThan(750);
  }, 30_000);
});
