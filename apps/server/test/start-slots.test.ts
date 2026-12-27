import { describe, expect, it } from "vitest";
import { crowdedMeter } from "../src/services/sessions/crowded";
import { StartSlots } from "../src/services/sessions/start-slots";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("start slots", () => {
  it("opens only a few agents at once, in order, and passes a slot on", async () => {
    const slots = new StartSlots(1);
    const first = await slots.acquire("r1");
    expect(slots.busy("r1")).toBe(true);
    let second: (() => void) | undefined;
    let ahead: number | undefined;
    const waiting = slots
      .acquire("r1", {
        onWait: (n) => {
          ahead = n;
        },
      })
      .then((release) => {
        second = release;
      });
    await tick();
    expect(ahead).toBe(0);
    expect(slots.waitingFor("r1")).toBe(1);
    expect(second).toBeUndefined();
    first();
    await waiting;
    expect(second).toBeDefined();
    // Another runner has slots of its own.
    expect(slots.busy("r2")).toBe(false);
    second?.();
    expect(slots.busy("r1")).toBe(false);
  });

  it("gives a released slot straight to the next start, not a new one", async () => {
    const slots = new StartSlots(1);
    const held = await slots.acquire("r1");
    const order: string[] = [];
    const second = slots.acquire("r1").then((release) => {
      order.push("second");
      return release;
    });
    await tick();
    const third = slots.acquire("r1").then((release) => {
      order.push("third");
      return release;
    });
    await tick();
    held();
    const secondRelease = await second;
    await tick();
    expect(order).toEqual(["second"]);
    secondRelease();
    const thirdRelease = await third;
    expect(order).toEqual(["second", "third"]);
    thirdRelease();
  });

  it("serves one line across projects, and a cancelled waiter leaves it", async () => {
    const slots = new StartSlots(1);
    const held = await slots.acquire("r1");
    const order: string[] = [];
    const controllers = new Map<string, AbortController>();
    const wait = (project: string) => {
      const controller = new AbortController();
      controllers.set(project, controller);
      return slots.acquire("r1", { signal: controller.signal }).then((release) => {
        order.push(project);
        return release;
      });
    };
    const a = wait("project-a");
    const b = wait("project-b");
    const c = wait("project-c");
    await tick();
    expect(slots.waitingFor("r1")).toBe(3);
    controllers.get("project-b")?.abort();
    await expect(b).rejects.toThrow();
    expect(slots.waitingFor("r1")).toBe(2);
    held();
    const aRelease = await a;
    expect(order).toEqual(["project-a"]);
    aRelease();
    const cRelease = await c;
    expect(order).toEqual(["project-a", "project-c"]);
    cRelease();
    expect(slots.busy("r1")).toBe(false);
  });

  it("passes on a slot granted in the same instant the wait was cancelled", async () => {
    const slots = new StartSlots(1);
    const held = await slots.acquire("r1");
    const controller = new AbortController();
    const waiting = slots.acquire("r1", { signal: controller.signal });
    await tick();
    // The slot is handed over, and the start is cancelled before it can take it.
    held();
    controller.abort();
    await expect(waiting).rejects.toThrow();
    expect(slots.busy("r1")).toBe(false);
  });

  it("starts one at a time while the computer is crowded, and catches up after", async () => {
    let crowded = true;
    const slots = new StartSlots(3, () => crowded);
    const first = await slots.acquire("r1");
    const open: string[] = [];
    const starts = ["a", "b", "c", "d"].map((name) =>
      slots.acquire("r1").then((release) => {
        open.push(name);
        return release;
      }),
    );
    await tick();
    expect(open).toEqual([]);
    first();
    const a = await starts[0];
    await tick();
    expect(open).toEqual(["a"]);
    crowded = false;
    a?.();
    await tick();
    expect(open).toEqual(["a", "b", "c", "d"]);
    expect(slots.activeFor("r1")).toBe(3);
  });

  it("is crowded with little memory, or after a while without idle time", () => {
    let at = 0;
    const load = { freeShare: 0.5, idleMs: 0, totalMs: 0 };
    const crowded = crowdedMeter(
      () => ({ ...load }),
      () => at,
    );
    expect(crowded()).toBe(false);
    load.freeShare = 0.05;
    expect(crowded()).toBe(true);
    load.freeShare = 0.5;
    at = 20_000;
    load.totalMs = 1_000;
    load.idleMs = 10;
    expect(crowded()).toBe(true);
    at = 40_000;
    load.totalMs = 2_000;
    load.idleMs = 510;
    expect(crowded()).toBe(false);
  });
});
