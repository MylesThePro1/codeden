import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentEventToNewEvent, type Session } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import {
  DelegateService,
  type DelegateServiceDeps,
} from "../src/services/delegate/delegate-service";
import { SessionRepo, type StoredStartMeta } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const TS = "2026-12-16T00:00:00.000Z";
const meta = (extra: Partial<StoredStartMeta> = {}): StoredStartMeta => ({
  workspaceMode: "worktree",
  workspaceFallback: null,
  forced: null,
  queuedBehind: [],
  ...extra,
});

interface Env {
  dir: string;
  service: DelegateService;
  repo: SessionRepo;
  store: EventStore;
  sends: Array<{ sessionId: string; text: string }>;
  releaseSends: () => void;
  parentId: string;
  close: () => Promise<void>;
}

/**
 * A DelegateService over a real event log with a stub session service whose sends stay in
 * flight until the test releases them — the window in which a concurrent finalize or the
 * group settle timer used to send the same batch twice (#162 review).
 */
function makeEnv(childGoals: string[], groupSize: number): Env {
  const dir = mkdtempSync(join(tmpdir(), "codeden-delegate-race-"));
  const database = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(database.db);
  const repo = new SessionRepo(database.db, store);
  const parentId = "parent-1";
  const parent: Session = {
    ...sampleSession,
    id: parentId,
    projectId: "p1",
    scope: { projectId: "p1" },
    status: "idle",
    createdAt: TS,
    updatedAt: TS,
  };
  repo.create(parent, meta());
  const children = childGoals.map((goal, i) => {
    const id = `child-${i + 1}`;
    const session: Session = {
      ...sampleSession,
      id,
      projectId: "p1",
      scope: { projectId: "p1" },
      parentSessionId: parentId,
      startedBy: { kind: "agent", id: parentId },
      purpose: goal,
      workKey: `delegate:race:${id}`,
      provider: "fake-alt",
      status: "running",
      rootThreadId: `${id}:thread-root`,
      createdAt: TS,
      updatedAt: TS,
    };
    repo.create(
      session,
      meta({
        delegate: {
          id: `delegation-${i + 1}`,
          parentSessionId: parentId,
          group: "race",
          groupSize,
          goal,
          state: "running",
          corrections: 0,
          stalledLevel: 0,
          approvalNotified: [],
          lastActivityAt: TS,
        },
      }),
    );
    return session;
  });

  const sends: Env["sends"] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sessions = {
    start: async () => {
      throw new Error("not used in this test");
    },
    send: async (sessionId: string, req: { input: { text: string } }) => {
      sends.push({ sessionId, text: req.input.text });
      await gate;
      return { status: "sent" as const };
    },
  } as unknown as DelegateServiceDeps["sessions"];
  const projects = {
    get: () => {
      throw new Error("not used in this test");
    },
  } as unknown as DelegateServiceDeps["projects"];

  const service = new DelegateService({
    db: database.db,
    store,
    repo,
    projects,
    sessions,
    providersOf: () => [],
    groupWindowMs: 40,
    sweepMs: 60_000,
  });
  const env: Env = {
    dir,
    service,
    repo,
    store,
    sends,
    releaseSends: release,
    parentId,
    close: async () => {
      service.stop();
      database.close();
      await removeTree(dir);
    },
  };
  return env;
}

const complete = (env: Env, childId: string, turnId: string) =>
  agentEventToNewEvent(childId, {
    type: "turn.completed",
    threadId: `${childId}:thread-root`,
    turnId,
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let env: Env | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

describe("delegate grouped delivery races (#162 review)", () => {
  it("sends a group exactly once when the settle timer fires during the parent send", async () => {
    env = makeEnv(["First race child", "Second race child"], 2);
    env.service.start();
    // Both children report together; the first finalize arms the settle timer, the second
    // starts delivery, and the timer then fires while that send is still in flight.
    env.store.append([complete(env, "child-1", "turn-1"), complete(env, "child-2", "turn-2")]);
    await sleep(300);
    expect(env.sends).toHaveLength(1);
    expect(env.sends[0]?.sessionId).toBe(env.parentId);
    expect(env.sends[0]?.text).toContain("child-1");
    expect(env.sends[0]?.text).toContain("child-2");

    env.releaseSends();
    await sleep(100);
    expect(env.sends).toHaveLength(1);
    for (const id of ["child-1", "child-2"]) {
      const record = env.service
        .childrenOf(env.parentId, "race")
        .find((c) => c.session.id === id)?.record;
      expect(record?.state).toBe("delivered");
    }
  });

  it("settles an under-filled group as partial exactly once", async () => {
    env = makeEnv(["Only race child"], 2);
    env.service.start();
    env.store.append([complete(env, "child-1", "turn-1")]);
    env.releaseSends();
    await sleep(400);
    expect(env.sends).toHaveLength(1);
    expect(env.sends[0]?.text).toContain("partial");
    expect(env.sends[0]?.text).toContain("1 of 2");
    const record = env.service.childrenOf(env.parentId, "race")[0]?.record;
    expect(record?.state).toBe("delivered");
  });
});
