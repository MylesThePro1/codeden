import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ProviderInfo, type QueuedMessage, type Session, Settings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { RoleSessions } from "../src/services/orchestration/role-sessions";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

/**
 * A failed health replace must not lose the waiting message (#158 recheck): when creating
 * the replacement role session throws, the retired session is un-archived, its queued
 * messages go back, and the plan's first (waiting) message is restored ahead of them.
 */
let dir: string;
let database: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-role-sessions-"));
  database = openDatabase(join(dir, "codeden.db"));
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

const pmSession: Session = {
  ...sampleSession,
  id: "pm1",
  role: "pm",
  projectId: "p1",
  workKey: "pm:private",
  scope: { projectId: "p1" },
  purpose: "Project manager for Private",
  provider: "opencode",
  model: "b",
  status: "idle",
};

const queuedMsg: QueuedMessage = {
  id: "q1",
  sessionId: "pm1",
  input: { text: "queued behind", attachments: [] },
  from: "user",
  createdAt: "2026-12-13T12:00:00.000Z",
};

describe("RoleSessions health replace failure (#158 recheck)", () => {
  it("restores the waiting first message ahead of the restored queue", async () => {
    const store = new EventStore(database.db);
    store.append([{ type: "session.created", sessionId: "pm1", payload: { session: pmSession } }]);
    const repo = new SessionRepo(database.db, store);

    const restoreQueued = vi.fn();
    const adoptQueued = vi.fn();
    const sessions = {
      start: vi.fn(async () => {
        throw new Error("runner refused the new session");
      }),
      stopKeepingQueue: vi.fn(async () => [queuedMsg]),
      restoreQueued,
      adoptQueued,
      update: vi.fn(async (_id: string, req: Partial<Session>) => ({ ...pmSession, ...req })),
      isDelivering: () => false,
      configuredProvider: () => "opencode",
    };
    const roles = new RoleSessions({
      db: database.db,
      repo,
      sessions: sessions as never,
      inbox: { list: () => [], close: () => {} } as never,
      projects: {
        get: () => ({
          id: "p1",
          name: "Private",
          slug: "private",
          path: "C:/tmp/private",
          defaultProvider: null,
        }),
      } as never,
      settings: { get: () => Settings.parse({}) } as never,
      runner: {
        isConnected: () => true,
        providers: () =>
          [
            { id: "p2", displayName: "P2", capabilities: {}, models: [{ id: "a" }] },
          ] as unknown as ProviderInfo[],
      } as never,
    });
    const waiting = { text: "waiting hello", attachments: [] };

    await expect(
      roles.fallBack(pmSession, {
        provider: "p2",
        model: "a",
        fallback: { home: "opencode", homeModel: "b", until: null, limited: {} },
        first: { input: waiting, from: "user" },
        why: "health",
      }),
    ).rejects.toThrow("runner refused");

    // The session is back as the role's (un-archived), and nothing was adopted anywhere.
    expect(repo.get("pm1").archivedAt).toBeNull();
    expect(adoptQueued).not.toHaveBeenCalled();
    // The waiting message is restored ahead of the queued one, addressed to the old session.
    expect(restoreQueued).toHaveBeenCalledOnce();
    const restored = restoreQueued.mock.calls[0]?.[0] as QueuedMessage[];
    expect(restored).toHaveLength(2);
    expect(restored[0]).toMatchObject({
      sessionId: "pm1",
      input: waiting,
      from: "user",
    });
    expect(Date.parse(restored[0]?.createdAt ?? "")).toBeLessThan(Date.parse(queuedMsg.createdAt));
    expect(restored[1]).toEqual(queuedMsg);
  });
});
