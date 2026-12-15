import { describe, expect, it } from "vitest";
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
      .acquire("r1", (n) => {
        ahead = n;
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
});
