import { describe, expect, it } from "vitest";
import { BuildLanes } from "../src/services/sessions/build-lanes";

/** Heavy-build admission (`maxConcurrentBuilds`), shared by session checks and the factory gate. */
describe("build lanes", () => {
  it("grants up to the limit, queues the rest in order and shows their place", async () => {
    let limit = 1;
    const lanes = new BuildLanes(() => limit);
    const first = lanes.take("p");
    expect(await first.granted).toBe(true);
    const places: number[] = [];
    const second = lanes.take("p", (n) => places.push(n));
    const third = lanes.take("p", (n) => places.push(n));
    expect(places).toEqual([1, 2]);
    // Another project has its own line.
    const other = lanes.take("q");
    expect(await other.granted).toBe(true);
    // The first gives its slot back: the next in line gets it and the rest move up.
    first.release();
    expect(await second.granted).toBe(true);
    expect(places.at(-1)).toBe(1);
    // A waiter let go leaves the line without a slot.
    third.release();
    expect(await third.granted).toBe(false);
    // A higher limit lets the line move when a slot is given back.
    const fourth = lanes.take("p");
    let granted = false;
    void fourth.granted.then((g) => {
      granted = g;
    });
    await Promise.resolve();
    expect(granted).toBe(false);
    limit = 2;
    second.release();
    expect(await fourth.granted).toBe(true);
    // Releasing twice is harmless.
    fourth.release();
    fourth.release();
  });
});
