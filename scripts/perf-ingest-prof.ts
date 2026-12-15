// Event-ingest / DB-write profile driver (Phase 1 measurement).
// Temp SQLite DB (never the real CodeDen home): 200 batches x 100 events via EventStore.append.
// Usage: node --import tsx scripts/perf-ingest-prof.ts [--cpu-prof ...]
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { openDatabase } from "../apps/server/src/db/client";
import { EventStore } from "../apps/server/src/events/store";

const dir = mkdtempSync(join(os.tmpdir(), "codeden-prof-ingest-"));
const { db, close } = openDatabase(join(dir, "bench.db"));
const store = new EventStore(db);
const BATCHES = 200,
  PER_BATCH = 100;
const t0 = performance.now();
for (let b = 0; b < BATCHES; b++) {
  const events = Array.from({ length: PER_BATCH }, (_, i) => ({
    sessionId: null,
    type: "pty.exited" as const,
    payload: { ptyId: `pty-bench-${b}-${i}` as never, exitCode: 0 },
  }));
  store.append(events);
}
const ms = performance.now() - t0;
console.log(
  `appended ${store.headSeq()} events in ${Math.round(ms)} ms (${Math.round((store.headSeq() / ms) * 1000)} events/s, ${(ms / BATCHES).toFixed(2)} ms/batch of ${PER_BATCH})`,
);
close();
rmSync(dir, { recursive: true, force: true });
