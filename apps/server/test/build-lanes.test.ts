import { describe, expect, it } from "vitest";
import {
  automaticBuildLanes,
  BuildLanes,
  resolveBuildLanes,
} from "../src/services/sessions/build-lanes";
import {
  MachinePressureMonitor,
  type MachinePressureReading,
} from "../src/services/sessions/machine-pressure";

/** Heavy-build admission (`maxConcurrentBuilds`), shared by session checks and the factory gate. */
describe("build lanes", () => {
  it("grants up to the limit, queues the rest in order and shows their place", async () => {
    let limit = 1;
    const lanes = new BuildLanes(() => limit);
    const first = lanes.take("p");
    expect(await first.granted).toBe(true);
    const places: number[] = [];
    const second = lanes.take("p", (p) => places.push(p.project));
    const third = lanes.take("p", (p) => places.push(p.project));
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

  it("holds new builds under pressure for auto and numeric limits, then grants the fair line on recovery", async () => {
    for (const setting of ["auto", 4] as const) {
      const machineLimit = resolveBuildLanes(setting);
      let reading: MachinePressureReading = {
        cpuPercent: 10,
        availableBytes: 8 * 1024 ** 3,
        totalBytes: 16 * 1024 ** 3,
      };
      let at = 0;
      const monitor = new MachinePressureMonitor({
        probe: async () => reading,
        now: () => at,
        recoveryMs: 20,
      });
      await monitor.sample();
      const lanes = new BuildLanes(
        () => 2,
        () => machineLimit,
        () => monitor.snapshot(),
      );
      const heldTicket = machineLimit > 1 ? lanes.take("held") : undefined;
      if (heldTicket) expect(await heldTicket.granted).toBe(true);
      const unsubscribe = monitor.onChange(() => lanes.recheck());
      reading = {
        cpuPercent: 10,
        availableBytes: 512 * 1024 ** 2,
        totalBytes: 16 * 1024 ** 3,
      };
      await monitor.sample();
      expect(monitor.snapshot()?.reason).toBe("memory");

      const reasons: Array<string | undefined> = [];
      const first = lanes.take("a", (place) => reasons.push(place.pressure?.reason));
      const second = lanes.take("b");
      let firstGranted = false;
      let secondGranted = false;
      void first.granted.then((value) => {
        firstGranted = value;
      });
      void second.granted.then((value) => {
        secondGranted = value;
      });
      await Promise.resolve();
      expect(firstGranted).toBe(false);
      expect(secondGranted).toBe(false);
      expect(reasons).toContain("memory");

      // A healthy sample begins recovery but doesn't remove pressure early.
      reading = { cpuPercent: 10, availableBytes: 8 * 1024 ** 3, totalBytes: 16 * 1024 ** 3 };
      await monitor.sample();
      expect(monitor.snapshot()?.reason).toBe("memory");
      // The second good sample completes the health window.
      await monitor.sample();
      at = 20;
      await monitor.sample();
      expect(monitor.snapshot()).toBeNull();
      await Promise.resolve();
      expect(firstGranted).toBe(true);
      if (machineLimit > (heldTicket ? 2 : 1)) expect(secondGranted).toBe(true);
      else expect(secondGranted).toBe(false);

      first.release();
      second.release();
      heldTicket?.release();
      unsubscribe();
      monitor.stop();
    }
  });

  it("Automatic keeps a core for the server and UI, and never promises memory it lacks", () => {
    const GB = 1024 ** 3;
    // cores - 1, so the server, UI and OS keep one (five on a six-core box).
    expect(automaticBuildLanes({ cores: 6, freeBytes: 32 * GB })).toBe(5);
    // Two lanes at least on a small machine, so one project's factory is not starved.
    expect(automaticBuildLanes({ cores: 2, freeBytes: 32 * GB })).toBe(2);
    // Nearly out of memory: one lane, however many cores.
    expect(automaticBuildLanes({ cores: 16, freeBytes: 512 * 1024 ** 2 })).toBe(1);
  });
});
