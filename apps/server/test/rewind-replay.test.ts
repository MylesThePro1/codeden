import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentEventToNewEvent, type NewEvent, ThreadItemsQuery } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

let dir: string;
let database: Database;
let store: EventStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-rewind-replay-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

/**
 * A session's log across a conversation rewind: two turns, the `rewound` divider the server
 * appends into the then-latest turn, and the session update carrying the fork copy's token.
 * Projections rebuilt by replaying this log into an empty database (a restart's view) must
 * show the swapped token, both turns, and the divider — the later turn is not erased.
 */
describe("rewind projection replay", () => {
  it("rebuilds the token swap, later turns and the divider from the log alone", () => {
    const a = (e: Parameters<typeof agentEventToNewEvent>[1]) => agentEventToNewEvent("s1", e);
    const log: NewEvent[] = [
      { type: "session.created", sessionId: "s1", payload: { session: sampleSession } },
      a({ type: "thread.started", thread: { id: "t1" } }),
      a({ type: "turn.started", threadId: "t1", turnId: "u1" }),
      a({
        type: "item.completed",
        threadId: "t1",
        turnId: "u1",
        item: {
          id: "i1",
          kind: "user_message",
          status: "completed",
          input: { text: "one", attachments: [] },
        },
      }),
      a({ type: "turn.completed", threadId: "t1", turnId: "u1", forkPoint: "fp1" }),
      a({ type: "turn.started", threadId: "t1", turnId: "u2" }),
      a({
        type: "item.completed",
        threadId: "t1",
        turnId: "u2",
        item: {
          id: "i2",
          kind: "user_message",
          status: "completed",
          input: { text: "two", attachments: [] },
        },
      }),
      a({ type: "turn.completed", threadId: "t1", turnId: "u2", forkPoint: "fp2" }),
      a({
        type: "item.completed",
        threadId: "t1",
        turnId: "u2",
        item: {
          id: "rewind-1",
          kind: "notice",
          status: "completed",
          level: "info",
          code: "rewound",
          message: "Conversation rewound to the end of turn 1.",
          data: { turnId: "u1", turnNumber: 1, scope: "conversation", restored: [], deleted: [] },
        },
      }),
      {
        type: "session.updated",
        sessionId: "s1",
        payload: {
          session: {
            ...sampleSession,
            status: "idle",
            rootThreadId: "t1",
            resumeToken: "tok-fork",
          },
        },
      },
    ];
    store.append(log);

    // Replay the whole log into an empty database, as a projection rebuild would.
    const freshDb = openDatabase(join(dir, "rebuilt.db"));
    try {
      const freshStore = new EventStore(freshDb.db);
      const raw = store.listAfter(0, 10_000);
      freshStore.append(
        raw.map((e) => ({ type: e.type, sessionId: e.sessionId, payload: e.payload }) as NewEvent),
      );
      const repo = new SessionRepo(freshDb.db, freshStore);
      const session = repo.get("s1");
      expect(session.resumeToken).toBe("tok-fork");
      expect(session.status).toBe("idle");
      expect(repo.rootTurnIds(session)).toEqual(["u1", "u2"]);
      const page = repo.threadPage("s1", "t1", ThreadItemsQuery.parse({ limit: 100 }));
      const notices = page.items.filter(
        (r) => r.item.kind === "notice" && r.item.code === "rewound",
      );
      expect(notices).toHaveLength(1);
      expect(notices[0]?.turnId).toBe("u2");
      const texts = page.items.flatMap((r) =>
        r.item.kind === "user_message" ? [r.item.input.text] : [],
      );
      expect(texts).toEqual(expect.arrayContaining(["one", "two"]));
    } finally {
      freshDb.close();
    }
  });
});
