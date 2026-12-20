import { agentEventToNewEvent, type NewEvent, type SessionSnapshot } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionSnapshot } from "../src/services/sessions/snapshot";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
let sessionId: string;
let itemOfTurn: (n: number) => string;
let snapshot: (query: Parameters<typeof sessionSnapshot>[2]) => SessionSnapshot;

beforeEach(() => {
  env = createGithubEnv();
  const session = env.addSession({ status: "idle" });
  sessionId = session.id;
  const events: NewEvent[] = [
    agentEventToNewEvent(sessionId, { type: "thread.started", thread: { id: "root" } }),
  ];
  const ids = new Map<number, string>();
  for (let n = 0; n < 150; n++) {
    const turnId = `u${n}`;
    events.push(
      agentEventToNewEvent(sessionId, { type: "turn.started", threadId: "root", turnId }),
      agentEventToNewEvent(sessionId, {
        type: "item.completed",
        threadId: "root",
        turnId,
        item: { id: `i${n}`, kind: "assistant_message", status: "completed", text: `reply ${n}` },
      }),
    );
    ids.set(n, `i${n}`);
  }
  env.store.append(events);
  env.repo.update(sessionId, (s) => ({ ...s, rootThreadId: "root" }));
  itemOfTurn = (n) => {
    const id = ids.get(n);
    if (!id) throw new Error(`no item for turn ${n}`);
    return id;
  };
  const deps = { db: env.db.db, store: env.store, artifacts: env.artifacts };
  snapshot = (query) => sessionSnapshot(deps, sessionId, query);
});

afterEach(async () => {
  await env.close();
});

describe("a transcript page is bounded (#27)", () => {
  it("reads only the requested root-turn window for the default page", () => {
    const orig = env.db.client.prepare.bind(env.db.client);
    let rootTurnRowsRead = 0;
    env.db.client.prepare = ((sql: string) => {
      const stmt = orig(sql);
      if (
        sql.includes('"turns"') &&
        sql.includes('"thread_id"') &&
        sql.toLowerCase().includes("select")
      ) {
        const realAll = stmt.all.bind(stmt);
        (stmt as unknown as { all: (...a: never[]) => unknown[] }).all = (...a: never[]) => {
          const rows = realAll(...a) as unknown[];
          rootTurnRowsRead += rows.length;
          return rows;
        };
        const realGet = stmt.get.bind(stmt);
        (stmt as unknown as { get: (...a: never[]) => unknown }).get = (...a: never[]) => {
          const row = realGet(...a) as unknown;
          if (row !== undefined) rootTurnRowsRead += 1;
          return row;
        };
      }
      return stmt;
    }) as typeof env.db.client.prepare;

    const latest = snapshot({ turns: 20 });
    expect(latest.turns).toHaveLength(20);
    expect(latest.earlierTurns).toBe(130);
    // The default page must not read the whole root-turn history (#392).
    expect(rootTurnRowsRead).toBeLessThanOrEqual(21);
  });

  it("opens the latest turns, then pages back with `before`", () => {
    const latest = snapshot({ turns: 20 });
    expect(latest.turns).toHaveLength(20);
    expect(latest.earlierTurns).toBe(130);
    const before = snapshot({ turns: 20, before: latest.turns[0]?.id });
    expect(before.turns).toHaveLength(20);
    expect(before.earlierTurns).toBe(110);
  });

  it("reaches back to an item by a page at most, never to the end of the session", () => {
    // A hit 140 turns back: one request reaches at most 100 turns back from the latest.
    const far = snapshot({ turns: 20, item: itemOfTurn(10) });
    expect(far.turns).toHaveLength(100);
    expect(far.earlierTurns).toBe(50);
    expect(far.items.some((r) => r.item.id === itemOfTurn(10))).toBe(false);

    // A hit within that window is included, with its context.
    const near = snapshot({ turns: 20, item: itemOfTurn(100) });
    expect(near.earlierTurns).toBe(100);
    expect(near.turns).toHaveLength(50);
    expect(near.items.some((r) => r.item.id === itemOfTurn(100))).toBe(true);

    // A hit the latest page already holds changes nothing.
    const latest = snapshot({ turns: 20, item: itemOfTurn(140) });
    expect(latest.earlierTurns).toBe(130);
    expect(latest.turns).toHaveLength(20);
  });
});
