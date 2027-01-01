import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UserInput } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { items } from "../src/db/schema";
import { EventStore } from "../src/events/store";
import { SessionRepo } from "../src/services/sessions/repo";
import { SessionNotes } from "../src/services/sessions/session-notes";
import { sampleSession, sampleSessionEvent } from "./helpers";
import { removeTree } from "./support/remove-tree";

interface Env {
  dir: string;
  db: Database;
  store: EventStore;
  repo: SessionRepo;
  notes: SessionNotes;
  sent: Array<{ sessionId: string; input: UserInput }>;
  close: () => void;
}

const envs: Env[] = [];

function setup(): Env {
  const dir = mkdtempSync(join(tmpdir(), "codeden-session-notes-"));
  const db = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(db.db);
  const repo = new SessionRepo(db.db, store);
  const sent: Env["sent"] = [];
  const notes = new SessionNotes({
    store,
    repo,
    send: async (sessionId, input) => {
      sent.push({ sessionId, input });
    },
  });
  notes.start();
  const env: Env = {
    dir,
    db,
    store,
    repo,
    notes,
    sent,
    close: () => {
      notes.stop();
      db.close();
      removeTree(dir);
    },
  };
  envs.push(env);
  return env;
}

afterEach(() => {
  for (const env of envs.splice(0)) env.close();
});

const NOTE = {
  type: "session.note" as const,
  sessionId: "s1",
  payload: {
    code: "outside_search",
    level: "warning" as const,
    text: "Stopped a long-running search with find (pid 42, 3 min): its starting path is outside your workspace.",
  },
};

describe("SessionNotes (#638)", () => {
  it("adds a notice to the last root turn and wakes the agent with the same text", async () => {
    const env = setup();
    env.store.append([...sampleSessionEvent(), NOTE]);
    await vi.waitFor(() => expect(env.sent).toHaveLength(1));
    expect(env.sent[0]?.sessionId).toBe("s1");
    expect(env.sent[0]?.input).toEqual({
      text: NOTE.payload.text,
      attachments: [],
      from: "codeden",
    });
    const rows = env.db.db.select().from(items).where(eq(items.sessionId, "s1")).all();
    const notice = rows.find((row) => row.kind === "notice");
    expect(notice).toMatchObject({
      sessionId: "s1",
      threadId: "t1",
      turnId: "u1",
      kind: "notice",
      status: "completed",
    });
    expect(notice?.id).toMatch(/^session-note-/);
    expect(notice?.data).toMatchObject({
      kind: "notice",
      status: "completed",
      level: "warning",
      code: "outside_search",
      message: NOTE.payload.text,
    });
  });

  it("still wakes a session that has no root turn yet", async () => {
    const env = setup();
    env.store.append([
      { type: "session.created", sessionId: "s1", payload: { session: sampleSession } },
      NOTE,
    ]);
    await vi.waitFor(() => expect(env.sent).toHaveLength(1));
    expect(env.sent[0]?.input.text).toBe(NOTE.payload.text);
    expect(env.db.db.select().from(items).all()).toEqual([]);
  });

  it("ignores other stored events", async () => {
    const env = setup();
    env.store.append(sampleSessionEvent());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.sent).toEqual([]);
  });
});
