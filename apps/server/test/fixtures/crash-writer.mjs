/**
 * A process that dies in the middle of one batched write, as the server's event store makes it:
 * events, their transcript projections and a runner's ack position in one transaction. After
 * `crashAfter` rows it writes the marker file and blocks inside the open transaction; the test
 * kills it there (SIGKILL: TerminateProcess on Windows). It speaks SQLite directly so it starts
 * in well under a second, and what is under test is the database's recovery, not its code.
 *   node crash-writer.mjs <db-file> <marker-file> <count> <crash-after>
 */
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [dbFile, markerFile, countArg, crashAfterArg] = process.argv.slice(2);
const count = Number(countArg);
const crashAfter = Number(crashAfterArg);
const ts = new Date().toISOString();

const db = new DatabaseSync(dbFile);
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("BEGIN IMMEDIATE;");
const insertEvent = db.prepare(
  "INSERT INTO events (session_id, type, payload, ts) VALUES (?, ?, ?, ?)",
);
const insertItem = db.prepare(
  "INSERT INTO items (session_id, id, thread_id, turn_id, position, kind, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
for (let i = 0; i < count; i++) {
  if (i === crashAfter) {
    writeFileSync(markerFile, `half-way: ${i} of ${count} rows written, nothing committed`);
    // Block inside the transaction until the test kills this process.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  const id = `crash-${i + 1}`;
  const item = JSON.stringify({ id, kind: "assistant_message", status: "in_progress", text: "" });
  insertEvent.run("s1", "agent.item.started", JSON.stringify({ id }), ts);
  insertItem.run("s1", id, "t1", "u1", i, "assistant_message", "in_progress", item, ts, ts);
}
// The ack position commits with the batch, exactly as `ingestRunnerEvents` writes it.
db.prepare(
  "INSERT INTO runner_state (runner_id, last_acked_seq, updated_at) VALUES (?, ?, ?) ON CONFLICT(runner_id) DO UPDATE SET last_acked_seq = excluded.last_acked_seq, updated_at = excluded.updated_at",
).run("r-crash", count, ts);
db.exec("COMMIT;");
db.close();
