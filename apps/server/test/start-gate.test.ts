import { describe, expect, it } from "vitest";
import { StartGate } from "../src/services/sessions/start-gate";

describe("StartGate", () => {
  it("opens at most its limit of agents at once, in order", async () => {
    const gate = new StartGate(2);
    const order: string[] = [];
    const first = await gate.acquire();
    const second = await gate.acquire();
    expect(gate.inUse).toBe(2);
    let third: (() => void) | undefined;
    const waiting = gate.acquire().then((release) => {
      third = release;
      order.push("third");
    });
    let fourth: (() => void) | undefined;
    const later = gate.acquire().then((release) => {
      fourth = release;
      order.push("fourth");
    });
    await Promise.resolve();
    expect(order).toEqual([]);
    expect(gate.waitingCount).toBe(2);

    first();
    await waiting;
    expect(order).toEqual(["third"]);
    second();
    await later;
    expect(order).toEqual(["third", "fourth"]);
    third?.();
    fourth?.();
    expect(gate.inUse).toBe(0);
    expect(gate.waitingCount).toBe(0);
  });

  it("gives a slot back only once", async () => {
    const gate = new StartGate(1);
    const release = await gate.acquire();
    release();
    release();
    expect(gate.inUse).toBe(0);
    // A second acquire still gets the only slot.
    const again = await gate.acquire();
    expect(gate.inUse).toBe(1);
    again();
  });
});
