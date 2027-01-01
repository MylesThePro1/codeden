import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Session, Settings } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import type { MachinePressure } from "../src/services/sessions/machine-pressure";
import { MachinePressureMonitor } from "../src/services/sessions/machine-pressure";
import { SessionRepo } from "../src/services/sessions/repo";
import {
  autoTurnLimit,
  memoryAllowsTurn,
  SharedTurnLimit,
  TURN_MEMORY_BYTES,
  TURN_MEMORY_RESERVE_BYTES,
  type TurnLimitRepo,
} from "../src/services/sessions/turn-limit";
import { removeTree } from "./support/remove-tree";

const GiB = 1024 ** 3;

function session(id: string, over: Partial<Session> = {}): Session {
  return {
    id,
    projectId: "project-a",
    role: "agent",
    parentSessionId: null,
    startedBy: { kind: "user" },
    purpose: id,
    workKey: `test:${id}`,
    scope: { projectId: "project-a" },
    progress: null,
    title: null,
    provider: "fake",
    model: null,
    effort: null,
    autonomy: "auto",
    status: "queued",
    cwd: ".",
    worktreePath: null,
    branch: null,
    baseBranch: null,
    issue: null,
    pr: null,
    resumeToken: null,
    runnerId: null,
    automationRunId: null,
    rootThreadId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    ...over,
  };
}

class FakeRepo implements TurnLimitRepo {
  readonly sessions = new Map<string, Session>();
  constructor(...all: Session[]) {
    for (const s of all) this.sessions.set(s.id, s);
  }
  inTurn(): Session[] {
    return [...this.sessions.values()].filter(
      (s) => s.role === "agent" && (s.status === "running" || s.status === "waiting"),
    );
  }
  waitingForTurn(): Session[] {
    return [...this.sessions.values()].filter((s) => s.workspace?.waiting?.kind === "turn");
  }
  find(id: string) {
    const found = this.sessions.get(id);
    return found ? { session: found } : undefined;
  }
  update(id: string, change: (s: Session) => Session): Session {
    const next = change(this.sessions.get(id) as Session);
    this.sessions.set(id, next);
    return next;
  }
}

function get(repo: FakeRepo, id: string): Session {
  const found = repo.find(id);
  if (!found) throw new Error(`missing session ${id}`);
  return found.session;
}

function limiter(
  repo: FakeRepo,
  opts: {
    limit?: number | "auto";
    freeBytes?: number;
    cores?: number;
    hasWork?: (id: string) => boolean;
    parallelTurns?: () => number;
    pressure?: () => MachinePressure | null;
    onPressureChange?: (listener: () => void) => () => void;
  } = {},
) {
  const started: string[] = [];
  const settings = Settings.parse({ sessions: { maxActiveTurns: opts.limit ?? "auto" } });
  const limit = new SharedTurnLimit({
    repo,
    settings: { get: () => settings },
    machine: async () => ({
      freeBytes: opts.freeBytes ?? 8 * GiB,
      cores: opts.cores ?? 8,
    }),
    ...(opts.pressure ? { pressure: opts.pressure } : {}),
    ...(opts.onPressureChange ? { onPressureChange: opts.onPressureChange } : {}),
    ...(opts.parallelTurns ? { parallelTurns: opts.parallelTurns } : {}),
    ...(opts.hasWork ? { hasWork: opts.hasWork } : {}),
    onSlot: (id) => {
      started.push(id);
      // What a real start does: take the slot for the waiting session.
      limit.admit(repo.find(id)?.session as Session);
    },
  });
  return { limit, started };
}

describe("autoTurnLimit", () => {
  it("fits turns in free memory beside the reserve, up to one per core", () => {
    // 8 GiB free: (8 - 1) / 0.5 = 14 turns, but only 8 cores.
    expect(autoTurnLimit({ freeBytes: 8 * GiB, cores: 8 })).toBe(8);
    // 2 GiB free on many cores: two turns fit beside the 1 GiB reserve.
    expect(autoTurnLimit({ freeBytes: 2 * GiB, cores: 32 })).toBe(2);
    // Below the reserve, only the first turn runs.
    expect(autoTurnLimit({ freeBytes: TURN_MEMORY_RESERVE_BYTES / 2, cores: 8 })).toBe(1);
    // A machine that reports no cores still runs one turn.
    expect(autoTurnLimit({ freeBytes: 8 * GiB, cores: 0 })).toBe(1);
    expect(
      autoTurnLimit({ freeBytes: TURN_MEMORY_RESERVE_BYTES + TURN_MEMORY_BYTES, cores: 8 }),
    ).toBe(1);
  });

  it("keeps the reserve free before another turn", () => {
    const low = { freeBytes: TURN_MEMORY_RESERVE_BYTES / 2, cores: 8 };
    expect(memoryAllowsTurn(low, 0)).toBe(true);
    expect(memoryAllowsTurn(low, 1)).toBe(false);
    expect(memoryAllowsTurn({ freeBytes: 2 * GiB, cores: 8 }, 3)).toBe(true);
  });
});

describe("SharedTurnLimit", () => {
  it("holds new turns for machine pressure, says why and place, and wakes them on recovery", async () => {
    const repo = new FakeRepo();
    let reading = { cpuPercent: 93, availableBytes: 8 * GiB, totalBytes: 16 * GiB };
    let at = 0;
    const monitor = new MachinePressureMonitor({
      probe: async () => reading,
      now: () => at,
      recoveryMs: 20,
    });
    await monitor.sample();
    const { limit, started } = limiter(repo, {
      pressure: () => monitor.snapshot(),
      onPressureChange: (listener) => monitor.onChange(() => listener()),
    });
    await limit.sample();
    const first = session("first");
    const second = session("second", { projectId: "project-b" });
    repo.sessions.set(first.id, first);
    repo.sessions.set(second.id, second);
    expect(limit.admit(first)).toBe(false);
    expect(limit.admit(second)).toBe(false);
    expect(get(repo, "first").workspace?.waiting?.reason).toContain("CPU pressure");
    expect(get(repo, "second").workspace?.waiting?.reason).toMatch(/Place 2 of 2/i);
    reading = { cpuPercent: 20, availableBytes: 8 * GiB, totalBytes: 16 * GiB };
    await monitor.sample();
    at = 20;
    await monitor.sample();
    expect(started).toEqual(["first", "second"]);
  });

  it("keeps orchestrator and PM turns exempt during machine pressure", () => {
    const repo = new FakeRepo();
    const { limit } = limiter(repo, {
      pressure: () => ({ reason: "memory", availableBytes: 1, totalBytes: GiB }),
    });
    expect(limit.admit(session("pm", { role: "pm" }))).toBe(true);
    expect(limit.admit(session("orchestrator", { role: "orchestrator" }))).toBe(true);
  });

  it("holds a second turn, says why and its place, then starts it oldest first", async () => {
    const repo = new FakeRepo(session("first", { status: "waiting" }));
    const { limit, started } = limiter(repo, { limit: 1 });
    await limit.sample();

    const second = session("second");
    repo.sessions.set(second.id, second);
    expect(limit.admit(second)).toBe(false);
    const waiting = repo.find("second")?.session.workspace?.waiting;
    expect(waiting?.kind).toBe("turn");
    expect(waiting?.reason).toMatch(/turn/i);
    expect(waiting?.reason).toMatch(/place 1 of 1/);

    // The running turn ends: the waiter takes the slot.
    repo.sessions.set("first", { ...get(repo, "first"), status: "idle" });
    limit.release("first");
    expect(started).toEqual(["second"]);
    expect(repo.find("second")?.session.workspace?.waiting).toBeUndefined();
  });

  it("serves the oldest wait first", async () => {
    const repo = new FakeRepo(
      session("a", { status: "running" }),
      session("b", { status: "running", projectId: "project-b" }),
    );
    const { limit, started } = limiter(repo, { limit: 2 });
    await limit.sample();
    for (const id of ["older", "newer"]) repo.sessions.set(id, session(id));
    expect(limit.admit(get(repo, "older"))).toBe(false);
    expect(limit.admit(get(repo, "newer"))).toBe(false);

    repo.sessions.set("a", { ...get(repo, "a"), status: "idle" });
    limit.release("a");
    expect(started).toEqual(["older"]);
  });

  it("drops a waiter with nothing left to serve instead of blocking a new turn", async () => {
    const repo = new FakeRepo(session("busy", { status: "running" }));
    const { limit } = limiter(repo, { limit: 1, hasWork: (id) => id !== "rejected" });
    await limit.sample();
    repo.sessions.set("rejected", session("rejected"));
    expect(limit.admit(get(repo, "rejected"))).toBe(false);
    expect(repo.find("rejected")?.session.workspace?.waiting?.kind).toBe("turn");

    repo.sessions.set("busy", { ...get(repo, "busy"), status: "idle" });
    const fresh = session("fresh");
    repo.sessions.set(fresh.id, fresh);
    // The rejected turn has no queued message or start: it is not served, and does not block.
    expect(limit.admit(fresh)).toBe(true);
    expect(repo.find("rejected")?.session.workspace?.waiting).toBeUndefined();
  });

  it("admits a queued start whose pending plan was taken out just before it asked (#459)", async () => {
    const repo = new FakeRepo(session("busy", { status: "running" }));
    // Starting a queued session clears its pending plan before it asks for a slot, so for a
    // moment it has no work on record: only the other waiter still has some.
    const starting = new Set<string>();
    const admitted: string[] = [];
    const settings = Settings.parse({ sessions: { maxActiveTurns: 1 } });
    const limit: SharedTurnLimit = new SharedTurnLimit({
      repo,
      settings: { get: () => settings },
      machine: async () => ({ freeBytes: 8 * GiB, cores: 8 }),
      hasWork: (id) => !starting.has(id),
      onSlot: (id) => {
        starting.add(id);
        if (limit.admit(get(repo, id))) admitted.push(id);
        starting.delete(id);
      },
    });
    await limit.sample();
    repo.sessions.set("q1", session("q1"));
    repo.sessions.set("q2", session("q2"));
    expect(limit.admit(get(repo, "q1"))).toBe(false);
    expect(limit.admit(get(repo, "q2"))).toBe(false);

    repo.sessions.set("busy", { ...get(repo, "busy"), status: "idle" });
    limit.release("busy");
    // The first in line gets the free slot instead of being dropped and sent to the back.
    expect(admitted).toEqual(["q1"]);
    expect(get(repo, "q1").workspace?.waiting).toBeUndefined();
    expect(get(repo, "q2").workspace?.waiting?.kind).toBe("turn");
  });

  it("leaves a slot for another project instead of giving one project every slot", async () => {
    const repo = new FakeRepo(
      session("a1", { status: "running" }),
      session("a2", { status: "running" }),
      session("a3", { status: "running" }),
    );
    const { limit, started } = limiter(repo, { limit: 3 });
    await limit.sample();
    // A holds every slot; A's next turn waits ahead of B's.
    repo.sessions.set("a4", session("a4"));
    repo.sessions.set("b1", session("b1", { projectId: "project-b" }));
    expect(limit.admit(get(repo, "a4"))).toBe(false);
    expect(limit.admit(get(repo, "b1"))).toBe(false);

    // One slot frees: A may not take it again while B waits, though A4 is older.
    repo.sessions.set("a1", { ...get(repo, "a1"), status: "idle" });
    limit.release("a1");
    expect(started).toEqual(["b1"]);
  });

  it("puts the line back after a restart, in waiting order", async () => {
    const repo = new FakeRepo(
      session("late", {
        workspace: {
          waiting: {
            retryAt: "2026-01-01T00:01:00.000Z",
            reason: "Waiting for a turn slot: place 2 of 2.",
            kind: "turn",
            since: "2026-01-01T00:00:02.000Z",
          },
        },
      }),
      session("early", {
        workspace: {
          waiting: {
            retryAt: "2026-01-01T00:01:00.000Z",
            reason: "Waiting for a turn slot: place 1 of 2.",
            kind: "turn",
            since: "2026-01-01T00:00:01.000Z",
          },
        },
      }),
    );
    const { limit, started } = limiter(repo, { limit: 2 });
    await limit.sample();
    limit.pump();
    expect(started).toEqual(["early", "late"]);
  });

  it("finds the waiting sessions a restart left in the real table", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codeden-turn-limit-"));
    const database = openDatabase(join(dir, "codeden.db"));
    try {
      const store = new EventStore(database.db);
      const repo = new SessionRepo(database.db, store);
      const waiting = (id: string, projectId: string, since: string) =>
        session(id, {
          projectId,
          workspace: {
            waiting: {
              retryAt: "2026-01-01T00:05:00.000Z",
              reason: `Waiting for a turn slot: ${id}.`,
              kind: "turn",
              since,
            },
          },
        });
      // Stored in the wrong order on purpose: the wait's own time orders the line.
      for (const s of [
        waiting("late", "project-b", "2026-01-01T00:00:02.000Z"),
        waiting("early", "project-a", "2026-01-01T00:00:01.000Z"),
      ])
        store.append([{ type: "session.created", sessionId: s.id, payload: { session: s } }]);

      const started: string[] = [];
      const limit = new SharedTurnLimit({
        repo,
        settings: { get: () => Settings.parse({ sessions: { maxActiveTurns: 2 } }) },
        machine: async () => ({ freeBytes: 8 * GiB, cores: 8 }),
        onSlot: (id) => started.push(id),
      });
      limit.pump();
      expect(started).toEqual(["early", "late"]);
    } finally {
      database.close();
      await removeTree(dir);
    }
  });

  it("keeps the orchestrator and project managers outside the limit", async () => {
    const repo = new FakeRepo(session("first", { status: "waiting" }));
    const { limit } = limiter(repo, { limit: 1 });
    await limit.sample();
    expect(limit.admit(session("pm", { role: "pm" }))).toBe(true);
    expect(limit.admit(session("orchestrator", { role: "orchestrator", projectId: null }))).toBe(
      true,
    );
    expect(repo.find("pm")?.session.workspace?.waiting).toBeUndefined();
  });
});

describe("a service with its own turn limit", () => {
  const freepi = (id: string, over: Partial<Session> = {}) =>
    session(id, { model: "freepi/deepseek-v4.1-flash", ...over });

  it("runs four Freepi turns at once and lets other services pass the fifth", () => {
    const repo = new FakeRepo(
      ...["f1", "f2", "f3", "f4", "f5", "f6"].map((id) => freepi(id)),
      session("kilo", { model: "kilo/beam", projectId: "project-b" }),
    );
    const { limit, started } = limiter(repo, { limit: 10 });
    for (const id of ["f1", "f2", "f3", "f4"]) expect(limit.admit(get(repo, id))).toBe(true);
    expect(limit.admit(get(repo, "f5"))).toBe(false);
    expect(limit.admit(get(repo, "kilo"))).toBe(true);
    // Behind the one already waiting for the same service.
    expect(limit.admit(get(repo, "f6"))).toBe(false);
    limit.release("f1");
    expect(started).toEqual(["f5"]);
  });

  it("holds freecode turns to its open chats, leaving the slots to other agents", () => {
    const ids = ["c1", "c2", "c3", "c4", "c5", "c6", "c7"];
    const repo = new FakeRepo(
      ...ids.map((id) => session(id, { provider: "freecode", model: "deepseek" })),
      session("other"),
    );
    let chats = 3;
    const { limit, started } = limiter(repo, { limit: 7, parallelTurns: () => chats });
    expect(ids.map((id) => limit.admit(get(repo, id)))).toEqual([
      ...[true, true, true],
      ...[false, false, false, false],
    ]);
    expect(limit.reason("c4")).toContain("free freecode chat (3 at a time)");
    expect(limit.admit(get(repo, "other"))).toBe(true);
    chats = 4;
    limit.pump();
    expect(started).toEqual(["c4"]);
  });
});
