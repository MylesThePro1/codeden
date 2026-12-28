import { describe, expect, it } from "vitest";
import {
  type OpenCodeGoLedgerRow,
  opencodeGoLimitWindows,
} from "../src/services/usage/opencode-go-limits";

const TZ = "America/New_York";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-28T03:00:00.000Z"); // 2026-12-27 22:00 EST

function row(
  at: number,
  reportedCostUsd: number | null,
  model = "opencode-go/deepseek-v4.1-flash",
): OpenCodeGoLedgerRow {
  const iso = new Date(at).toISOString();
  return { model, reportedCostUsd, ts: iso, updatedAt: iso };
}

describe("OpenCode Go estimated limit windows", () => {
  it("shows nothing before any reported opencode-go cost is recorded", () => {
    expect(opencodeGoLimitWindows([], NOW, TZ)).toEqual([]);
    expect(
      opencodeGoLimitWindows(
        [
          row(NOW - HOUR, 10, "opencode/muse-ember-1.1-free"),
          row(NOW - HOUR, null),
          row(NOW - HOUR, Number.NaN),
        ],
        NOW,
        TZ,
      ),
    ).toEqual([]);
  });

  it("estimates the 5-hour, weekly and 11th-to-11th monthly windows from reported costs", () => {
    const windows = opencodeGoLimitWindows(
      [
        row(NOW - 0.5 * HOUR, 12),
        row(NOW - 3 * HOUR, 4),
        row(NOW - 6 * HOUR, 20),
        row(NOW - 3 * DAY, 30),
        row(NOW - 10 * DAY, 45),
        // Outside every current window, and a non-opencode-go model.
        row(NOW - 20 * DAY, 100),
        row(NOW - HOUR, 50, "opencode-go-other/model"),
      ],
      NOW,
      TZ,
    );
    expect(windows).toEqual([
      {
        provider: "opencode-go",
        windowId: "5h",
        label: "5-hour window",
        status: "ok",
        usedPercent: 40,
        usedPercentAt: new Date(NOW).toISOString(),
        resetsAt: new Date(NOW - 0.5 * HOUR + 5 * HOUR).toISOString(),
        observedAt: new Date(NOW).toISOString(),
        stale: false,
        estimated: true,
      },
      {
        provider: "opencode-go",
        windowId: "weekly",
        label: "Weekly",
        status: "ok",
        usedPercent: 66,
        usedPercentAt: new Date(NOW).toISOString(),
        resetsAt: new Date(NOW - 0.5 * HOUR + 7 * DAY).toISOString(),
        observedAt: new Date(NOW).toISOString(),
        stale: false,
        estimated: true,
      },
      {
        provider: "opencode-go",
        windowId: "monthly",
        label: "Monthly",
        status: "ok",
        usedPercent: 55.5,
        usedPercentAt: new Date(NOW).toISOString(),
        resetsAt: "2027-01-11T05:00:00.000Z",
        observedAt: new Date(NOW).toISOString(),
        stale: false,
        estimated: true,
      },
    ]);
  });

  it("renews the monthly window at local midnight on the 11th", () => {
    const now = Date.parse("2027-01-05T12:00:00.000Z");
    const windows = opencodeGoLimitWindows(
      [
        row(Date.parse("2026-12-10T23:59:59.000Z"), 5),
        row(Date.parse("2026-12-11T00:00:00.000Z"), 10),
        row(Date.parse("2026-12-20T12:00:00.000Z"), 5),
        row(Date.parse("2027-01-02T12:00:00.000Z"), 20),
        row(Date.parse("2027-01-05T12:00:01.000Z"), 100),
      ],
      now,
      "UTC",
    );
    expect(windows.find((w) => w.windowId === "monthly")).toMatchObject({
      usedPercent: 17.5,
      status: "ok",
      resetsAt: "2027-01-11T00:00:00.000Z",
    });

    // At local midnight on the 11th a new period starts.
    const renewed = Date.parse("2027-01-11T00:00:00.000Z");
    const after = opencodeGoLimitWindows(
      [row(Date.parse("2027-01-10T23:59:59.000Z"), 100), row(renewed, 10)],
      renewed,
      "UTC",
    );
    expect(after.find((w) => w.windowId === "monthly")).toMatchObject({
      usedPercent: 5,
      resetsAt: "2027-02-11T00:00:00.000Z",
    });
  });

  it("marks a window limited at its limit and caps the reading at 100%", () => {
    const windows = opencodeGoLimitWindows([row(NOW - HOUR, 50), row(NOW - 2 * DAY, 100)], NOW, TZ);
    expect(windows.map((w) => [w.windowId, w.status, w.usedPercent])).toEqual([
      ["5h", "limited", 100],
      ["weekly", "limited", 100],
      ["monthly", "ok", 75],
    ]);
  });

  it("counts rolling windows from updatedAt and leaves out a cost exactly one window old", () => {
    const windows = opencodeGoLimitWindows(
      [
        {
          model: "opencode-go/deepseek-v4.1-flash",
          reportedCostUsd: 20,
          ts: new Date(NOW - 12 * HOUR).toISOString(),
          updatedAt: new Date(NOW - HOUR).toISOString(),
        },
        row(NOW - 5 * HOUR, 40),
        row(NOW - 5 * HOUR - 1, 1),
        row(NOW + 1, 40),
      ],
      NOW,
      TZ,
    );
    expect(windows.find((w) => w.windowId === "5h")).toMatchObject({
      usedPercent: 50,
      resetsAt: new Date(NOW - HOUR + 5 * HOUR).toISOString(),
    });
    expect(windows.find((w) => w.windowId === "weekly")).toMatchObject({
      usedPercent: 61,
      resetsAt: new Date(NOW - HOUR + 7 * DAY).toISOString(),
    });
  });
});
