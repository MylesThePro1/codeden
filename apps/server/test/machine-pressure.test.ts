import { describe, expect, it } from "vitest";
import { BuildLanes } from "../src/services/sessions/build-lanes";
import {
  MACHINE_PRESSURE_CPU_PERCENT,
  MACHINE_PRESSURE_MEMORY_RESERVE_BYTES,
  MachinePressureMonitor,
} from "../src/services/sessions/machine-pressure";

const GiB = 1024 ** 3;

describe("machine pressure", () => {
  it("enters on CPU or available-memory pressure and reports readings", async () => {
    let reading = {
      cpuPercent: MACHINE_PRESSURE_CPU_PERCENT,
      availableBytes: 8 * GiB,
      totalBytes: 16 * GiB,
    };
    const monitor = new MachinePressureMonitor({ probe: async () => reading });
    await monitor.sample();
    expect(monitor.snapshot()).toMatchObject({ reason: "cpu", cpuPercent: 90 });

    reading = {
      cpuPercent: 10,
      availableBytes: MACHINE_PRESSURE_MEMORY_RESERVE_BYTES - 1,
      totalBytes: 16 * GiB,
    };
    await monitor.sample();
    expect(monitor.snapshot()).toMatchObject({
      reason: "memory",
      availableBytes: MACHINE_PRESSURE_MEMORY_RESERVE_BYTES - 1,
    });
  });

  it("requires sustained healthy readings before recovery and fails open on probe errors", async () => {
    let at = 0;
    let fail = false;
    let reading: { cpuPercent: number | null; availableBytes: number; totalBytes: number } = {
      cpuPercent: 95,
      availableBytes: 8 * GiB,
      totalBytes: 16 * GiB,
    };
    const monitor = new MachinePressureMonitor({
      probe: async () => {
        if (fail) throw new Error("offline");
        return reading;
      },
      now: () => at,
      recoveryMs: 20_000,
      log: () => {},
    });
    await monitor.sample();
    expect(monitor.snapshot()?.reason).toBe("cpu");
    reading = { cpuPercent: 20, availableBytes: 8 * GiB, totalBytes: 16 * GiB };
    await monitor.sample();
    // One good CPU sample is not enough to call machine pressure recovered.
    expect(monitor.snapshot()?.reason).toBe("cpu");
    reading = { cpuPercent: null, availableBytes: 8 * GiB, totalBytes: 16 * GiB };
    at = 10_000;
    await monitor.sample();
    expect(monitor.snapshot()?.reason).toBe("cpu");
    reading = { cpuPercent: 20, availableBytes: 8 * GiB, totalBytes: 16 * GiB };
    at = 20_000;
    await monitor.sample();
    expect(monitor.snapshot()?.reason).toBe("cpu");
    at = 40_000;
    await monitor.sample();
    expect(monitor.snapshot()).toBeNull();

    reading = { cpuPercent: 95, availableBytes: 8 * GiB, totalBytes: 16 * GiB };
    await monitor.sample();
    fail = true;
    await monitor.sample();
    expect(monitor.snapshot()).toBeNull();
  });

  it("does not let an unresolved probe block synchronous admission", async () => {
    let calls = 0;
    const monitor = new MachinePressureMonitor({
      probe: () => {
        calls++;
        return new Promise(() => {});
      },
    });
    void monitor.sample();
    const lanes = new BuildLanes(
      () => 1,
      () => 1,
      () => monitor.snapshot(),
    );
    const ticket = lanes.take("p");
    expect(monitor.snapshot()).toBeNull();
    expect(await ticket.granted).toBe(true);
    expect(calls).toBe(1);
    ticket.release();
  });
});
