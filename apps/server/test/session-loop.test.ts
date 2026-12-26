import { type ProviderInfo, parseLoopCommand } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionRoutes } from "../src/routes/sessions";
import type { AppServices } from "../src/services/container";
import { conflict } from "../src/services/errors";
import { SessionLoops, type SessionLoopsDeps } from "../src/services/sessions/loop";
import { createGoalEnv, type GoalEnv, until, user, wait } from "./support/goal-env";

let g: GoalEnv;
let now: number;
let stopped: boolean;
let overBudget: string | null;
let queued: boolean;
let loops: SessionLoops;
let free: boolean | undefined;
let modelsChecked: boolean;

const minutes = (n: number) => {
  now += n * 60_000;
};

function create(overrides: Partial<SessionLoopsDeps> = {}): SessionLoops {
  const created = new SessionLoops({
    db: g.env.db.db,
    store: g.env.store,
    repo: g.env.repo,
    project: () => g.env.githubProject,
    provider: (session) =>
      ({
        id: session.provider,
        modelsChecked,
        models: [{ id: session.model ?? "m-1", label: "M", efforts: [], isDefault: true, free }],
      }) as unknown as ProviderInfo,
    globalStop: () => stopped,
    send: (id, input) => g.sessions.send(id, { input, whenBusy: "reject" }, "codeden"),
    hasPendingMessage: (id) => queued || g.sessions.isDelivering(id),
    dropQueued: (id, text) => g.sessions.dropQueuedText(id, "codeden", text),
    overBudget: async () => overBudget,
    checksRunning: () => false,
    now: () => new Date(now),
    ...overrides,
  });
  created.start();
  return created;
}

/** A session whose first turn has ended. */
async function idleSession(): Promise<string> {
  const id = g.newSession();
  g.turn(id, user("hello"));
  await until(() => g.env.repo.get(id).status === "idle");
  return id;
}

/** Wait for the run's scripted turn to end and the loop to reschedule from it. */
async function settled(id: string): Promise<void> {
  await until(() => g.env.repo.get(id).status === "idle");
  await wait(20);
}

beforeEach(() => {
  g = createGoalEnv();
  now = Date.parse("2026-12-24T10:00:00Z");
  stopped = false;
  overBudget = null;
  queued = false;
  free = true;
  modelsChecked = true;
  loops = create();
});

afterEach(async () => {
  loops.stop();
  await g.close();
});

describe("/loop", () => {
  it("parses the command", () => {
    expect(parseLoopCommand("/loop 5m check CI")).toEqual({
      action: "start",
      intervalMin: 5,
      prompt: "check CI",
    });
    expect(parseLoopCommand("/loop 2h x")).toMatchObject({ intervalMin: 120 });
    expect(parseLoopCommand("/loop check CI")).toMatchObject({ intervalMin: 10 });
    expect(parseLoopCommand("/loop stop")).toEqual({ action: "stop" });
    expect(parseLoopCommand("/loop 30s x")).toMatchObject({ action: "invalid" });
    expect(parseLoopCommand("/loop 10m")).toMatchObject({ action: "invalid" });
    expect(parseLoopCommand("/loop")).toMatchObject({ action: "invalid" });
    expect(parseLoopCommand("/loops x")).toBeNull();
    expect(parseLoopCommand("/loop 5m --paid big-1 check CI")).toEqual({
      action: "start",
      intervalMin: 5,
      prompt: "check CI",
      paidModel: "big-1",
    });
    expect(parseLoopCommand("/loop --paid big-1")).toMatchObject({ action: "invalid" });
  });

  it("runs at once, then a full interval after each turn ends", async () => {
    const id = await idleSession();
    await loops.set(id, { prompt: "check CI", intervalMin: 5 });
    expect(g.sends()).toHaveLength(1);
    expect(g.sends()[0]).toMatchObject({ from: "codeden" });
    await settled(id);
    minutes(4);
    await loops.tick();
    expect(g.sends()).toHaveLength(1);
    minutes(1);
    await loops.tick();
    expect(g.sends()).toHaveLength(2);
    expect(loops.get(id)?.runs).toBe(2);
  });

  it("never interrupts or piles up, and pauses when it must", async () => {
    const id = await idleSession();
    await loops.set(id, { prompt: "p", intervalMin: 1 });
    await settled(id);
    minutes(30);
    const blocked = async () => {
      await loops.tick();
      expect(g.sends()).toHaveLength(1);
    };
    queued = true;
    await blocked();
    queued = false;
    stopped = true;
    await blocked();
    stopped = false;
    overBudget = "spent";
    await blocked();
    overBudget = null;
    for (const status of ["running", "waiting", "failed"] as const) {
      g.env.repo.update(id, (s) => ({ ...s, status }));
      await blocked();
    }
    g.env.repo.update(id, (s) => ({
      ...s,
      status: "idle",
      limited: {
        turnId: "u1",
        error: { code: "rate_limit", message: "limit" },
        since: new Date(now).toISOString(),
        resetsAt: null,
        choice: null,
        snoozedUntil: null,
      },
    }));
    await blocked();
    g.env.repo.update(id, (s) => ({ ...s, limited: null }));
    await loops.tick();
    await loops.tick();
    expect(g.sends()).toHaveLength(2);
  });

  it("never sends a second run while one is being sent, and a replaced loop stays replaced", async () => {
    const id = await idleSession();
    await loops.set(id, { prompt: "old", intervalMin: 1 });
    await settled(id);
    loops.stop();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    loops = create({
      overBudget: async () => {
        await gate;
        return null;
      },
    });
    minutes(2);
    const ticks = [loops.tick(), loops.tick()];
    const replaced = loops.set(id, { prompt: "new", intervalMin: 7 });
    release();
    await Promise.all([...ticks, replaced]);
    expect(g.sends()).toHaveLength(1);
    expect(loops.get(id)).toMatchObject({ prompt: "new", intervalMin: 7, runs: 0 });
    await Promise.all([loops.tick(), loops.tick()]);
    expect(g.sends()).toHaveLength(2);
    expect(g.sends()[1]?.text).toContain("new");
  });

  it("only runs on a free model unless the user named the paid one", async () => {
    const id = await idleSession();
    g.env.repo.update(id, (s) => ({ ...s, model: "big-1" }));
    for (const paid of [false, undefined]) {
      free = paid;
      await expect(loops.set(id, { prompt: "p" })).rejects.toThrow(/only use free models/);
    }
    await expect(loops.set(id, { prompt: "p", paidModel: "other" })).rejects.toThrow(/not other/);
    expect(loops.get(id)).toBeNull();
    expect(g.sends()).toHaveLength(0);

    await loops.set(id, { prompt: "p", intervalMin: 1, paidModel: "big-1" });
    expect(g.sends()).toHaveLength(1);
    await settled(id);
    // The name covers that model only: another paid one ends the loop.
    g.env.repo.update(id, (s) => ({ ...s, model: "big-2" }));
    minutes(1);
    await loops.tick();
    expect(loops.get(id)).toBeNull();
    expect(g.sends()).toHaveLength(1);
  });

  it("waits while the model list is unchecked, and ends when the model turns paid", async () => {
    const id = await idleSession();
    modelsChecked = false;
    await loops.set(id, { prompt: "p", intervalMin: 1 });
    expect(g.sends()).toHaveLength(0);
    modelsChecked = true;
    await loops.tick();
    expect(g.sends()).toHaveLength(1);
    await settled(id);
    free = false;
    minutes(1);
    await loops.tick();
    expect(g.sends()).toHaveLength(1);
    expect(loops.get(id)).toBeNull();
  });

  it("ends after three sends in a row fail, but not when the session was only busy", async () => {
    const id = await idleSession();
    await loops.set(id, { prompt: "p", intervalMin: 1 });
    await settled(id);
    loops.stop();
    let error: Error = conflict("busy", "session_busy");
    loops = create({ send: () => Promise.reject(error) });
    const fail = async (times: number) => {
      for (let i = 0; i < times; i++) {
        minutes(1);
        await loops.tick();
      }
    };
    await fail(5);
    expect(loops.get(id)?.runs).toBe(1);
    error = new Error("offline");
    await fail(2);
    expect(loops.get(id)?.failures).toBe(2);
    await fail(1);
    expect(loops.get(id)).toBeNull();
  });

  it("leaves nothing behind when stopped: no queued run, no loop on a resumed session", async () => {
    const id = await idleSession();
    await loops.set(id, { prompt: "p", intervalMin: 1 });
    await settled(id);
    const text = g.sends()[0]?.text ?? "";
    g.env.repo.update(id, (s) => ({ ...s, status: "running" }));
    await g.sessions.send(id, { input: user(text), whenBusy: "queue" }, "codeden");
    await g.sessions.send(id, { input: user("mine"), whenBusy: "queue" });
    loops.end(id, "you stopped it");
    expect(g.sessions.dropQueued(id, "codeden")).toBe(0);
    expect(g.sessions.dropQueued(id, "user")).toBe(1);

    g.env.repo.update(id, (s) => ({ ...s, status: "idle" }));
    await loops.set(id, { prompt: "p", intervalMin: 1 });
    await settled(id);
    g.env.repo.update(id, (s) => ({ ...s, status: "stopped" }));
    g.env.repo.update(id, (s) => ({ ...s, status: "idle" }));
    await until(() => loops.get(id) === null);
  });

  it.each(["interrupt", "stop"])(
    "ends on the user's Stop (%s) and never fires again",
    async (path) => {
      const id = await idleSession();
      await loops.set(id, { prompt: "p", intervalMin: 1 });
      await settled(id);
      const end = async () => g.env.repo.update(id, (s) => ({ ...s, status: "interrupted" }));
      const services = { loops, sessions: { interrupt: end, stop: end } } as unknown as AppServices;
      const res = await sessionRoutes(services, "t").request(`/${id}/${path}`, { method: "POST" });
      expect(res.status).toBe(200);
      minutes(5);
      await loops.tick();
      expect(loops.get(id)).toBeNull();
      expect(g.sends()).toHaveLength(1);
    },
  );

  it("survives a restart without firing missed runs", async () => {
    const id = await idleSession();
    await loops.set(id, { prompt: "p", intervalMin: 10 });
    await settled(id);
    loops.stop();
    minutes(120);
    loops = create();
    await loops.tick();
    expect(g.sends()).toHaveLength(1);
    minutes(10);
    await loops.tick();
    expect(g.sends()).toHaveLength(2);
  });

  it("ends at the run limit, after 24 hours, on archive and on request", async () => {
    const id = await idleSession();
    await loops.set(id, { prompt: "p", maxRuns: 1 });
    await settled(id);
    minutes(10);
    await loops.tick();
    expect(loops.get(id)).toBeNull();
    expect(g.sends()).toHaveLength(1);
    const notes = () => g.env.repo.rootItems(g.env.repo.get(id), ["notice"]);
    expect(JSON.stringify(notes())).toContain("maximum number of runs");

    await loops.set(id, { prompt: "p" });
    await settled(id);
    minutes(24 * 60);
    await loops.tick();
    expect(loops.get(id)).toBeNull();

    await loops.set(id, { prompt: "p" });
    await settled(id);
    g.env.repo.update(id, (s) => ({ ...s, archivedAt: new Date(now).toISOString() }));
    await loops.tick();
    expect(loops.get(id)).toBeNull();

    g.env.repo.update(id, (s) => ({ ...s, archivedAt: null }));
    await loops.set(id, { prompt: "p" });
    expect(loops.end(id, "you stopped it")).toBe(true);
    expect(loops.end(id, "you stopped it")).toBe(false);
  });
});
