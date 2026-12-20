import { describe, expect, it } from "vitest";
import {
  classifyProbeError,
  countOpenCodeServers,
  cpuPercentBetween,
  groupErrors,
  isHardLimit,
  kneeReason,
  matchesModelId,
  parseRetryAfter,
  percentiles,
  summarizeLevel,
  type TurnResult,
} from "../scripts/free-model-probe-lib";

describe("classifyProbeError", () => {
  it("reads a rate limit from its status and keeps the message verbatim", () => {
    const error = classifyProbeError({
      type: "ProviderRateLimitError",
      status: 429,
      message: "Rate limit exceeded. Please retry after 30s.",
      retryAfterMs: 30_000,
    });
    expect(error.class).toBe("rate_limited");
    expect(error.message).toBe("Rate limit exceeded. Please retry after 30s.");
    expect(error.retryAfterMs).toBe(30_000);
  });

  it("classifies the named families", () => {
    expect(classifyProbeError({ status: 401, message: "Unauthorized" }).class).toBe("auth");
    expect(classifyProbeError({ message: "model not found: opencode/x" }).class).toBe(
      "model_unavailable",
    );
    expect(
      classifyProbeError({ message: "This model's maximum context length is 200000 tokens" }).class,
    ).toBe("context");
    expect(classifyProbeError({ status: 503, message: "Service Unavailable" }).class).toBe(
      "endpoint_unavailable",
    );
    expect(classifyProbeError({ message: "something odd" }).class).toBe("other");
  });

  it("lets a 429 win over model wording in the same error", () => {
    expect(
      classifyProbeError({ status: 429, message: "model is temporarily unavailable" }).class,
    ).toBe("rate_limited");
  });
});

describe("isHardLimit", () => {
  const rate = (message: string) =>
    classifyProbeError({ status: 429, message, type: "ProviderRateLimitError" });

  it("treats an account limit as a hard stop but a plain rate limit as a soft one", () => {
    expect(isHardLimit(rate("Daily quota reached for this account"))).toBe(true);
    expect(isHardLimit(rate("Rate limit exceeded, retry shortly"))).toBe(false);
  });

  it("stops on a refused credential too", () => {
    expect(isHardLimit(classifyProbeError({ status: 401, message: "Unauthorized" }))).toBe(true);
  });
});

describe("percentiles", () => {
  it("reports nearest-rank p50 and p95", () => {
    expect(percentiles([10, 1, 2, 3, 4, 5, 6, 7, 8, 9])).toEqual({ p50: 5, p95: 10, count: 10 });
    expect(percentiles([42])).toEqual({ p50: 42, p95: 42, count: 1 });
    expect(percentiles([])).toEqual({ p50: 0, p95: 0, count: 0 });
  });
});

describe("groupErrors", () => {
  it("groups by class and counts each exact message", () => {
    const errors = [
      classifyProbeError({ status: 429, message: "slow down" }),
      classifyProbeError({ status: 429, message: "slow down" }),
      classifyProbeError({ status: 401, message: "bad key" }),
    ];
    expect(groupErrors(errors)).toEqual([
      { class: "rate_limited", count: 2, messages: [{ message: "slow down", count: 2 }] },
      { class: "auth", count: 1, messages: [{ message: "bad key", count: 1 }] },
    ]);
  });
});

describe("kneeReason", () => {
  const point = (concurrency: number, p95TurnMs: number) => ({
    concurrency,
    p50TurnMs: p95TurnMs / 2,
    p95TurnMs,
  });

  it("fires when p95 grows clearly faster than concurrency", () => {
    expect(kneeReason(point(2, 1000), point(4, 3000))).toMatch(/superlinear/);
  });

  it("stays quiet for linear growth, a marginal p95 bump or a small absolute increase", () => {
    expect(kneeReason(point(2, 1000), point(4, 1800))).toBeUndefined();
    // The measured first-ladder case: 2.17x p95 for 2x concurrency is within the margin.
    expect(kneeReason(point(4, 2379), point(8, 5152))).toBeUndefined();
    expect(kneeReason(point(2, 100), point(4, 250))).toBeUndefined();
    expect(kneeReason(undefined, point(2, 100))).toBeUndefined();
  });
});

describe("summarizeLevel", () => {
  const turn = (over: Partial<TurnResult>): TurnResult => ({
    index: 0,
    ok: true,
    turnMs: 1000,
    ...over,
  });

  it("counts turns, aggregates latencies and stops on a rate limit with its backoff", () => {
    const level = summarizeLevel({
      model: "opencode/free",
      concurrency: 3,
      turns: [
        turn({ index: 0, startMs: 100, turnMs: 1000 }),
        turn({ index: 1, startMs: 200, turnMs: 2000 }),
        turn({
          index: 2,
          ok: false,
          turnMs: 300,
          error: classifyProbeError({
            status: 429,
            message: "Rate limit exceeded",
            retryAfterMs: 5000,
          }),
        }),
      ],
      machine: { cpuPercent: 10, freeRamMb: 1000, totalRamMb: 8000, openCodeServers: 1 },
    });
    expect(level.succeeded).toBe(2);
    expect(level.failed).toBe(1);
    expect(level.startLatency).toEqual({ p50: 100, p95: 200, count: 2 });
    expect(level.turnLatency).toEqual({ p50: 1000, p95: 2000, count: 3 });
    expect(level.errors.map((e) => e.class)).toEqual(["rate_limited"]);
    expect(level.stopLadder).toBe(true);
    expect(level.kneeReason).toMatch(/rate limited/);
    expect(level.backoffMs).toBe(5000);
    expect(level.hardLimit).toBe(false);
  });

  it("keeps climbing a clean, linear level", () => {
    const level = summarizeLevel({
      model: "opencode/free",
      concurrency: 4,
      turns: [turn({ turnMs: 1000 }), turn({ turnMs: 1100 }), turn({ turnMs: 1200 })],
      machine: { cpuPercent: 10, freeRamMb: 1000, totalRamMb: 8000, openCodeServers: 1 },
      previous: { concurrency: 2, p50TurnMs: 900, p95TurnMs: 1000 },
    });
    expect(level.stopLadder).toBe(false);
    expect(level.kneeReason).toBeUndefined();
  });

  it("marks a hard limit for the whole probe", () => {
    const level = summarizeLevel({
      model: "opencode/free",
      concurrency: 2,
      turns: [
        turn({
          ok: false,
          error: classifyProbeError({
            status: 429,
            message: "Daily quota exhausted",
            type: "ProviderRateLimitError",
          }),
        }),
      ],
      machine: { cpuPercent: 10, freeRamMb: 1000, totalRamMb: 8000, openCodeServers: 1 },
    });
    expect(level.hardLimit).toBe(true);
  });
});

describe("cpuPercentBetween", () => {
  it("computes busy percent from idle and total deltas", () => {
    const before = [{ idle: 100, total: 200 }];
    const after = [{ idle: 150, total: 300 }];
    expect(cpuPercentBetween(before, after)).toBe(50);
    expect(cpuPercentBetween(before, before)).toBe(0);
  });
});

describe("countOpenCodeServers", () => {
  it("counts serve command lines through shims and node, not other uses", () => {
    expect(
      countOpenCodeServers([
        String.raw`C:\Users\u\AppData\Roaming\npm\opencode.cmd serve --stdio --hostname 127.0.0.1`,
        String.raw`node "C:\Users\u\AppData\Roaming\npm\node_modules\opencode\bin\opencode.js" serve --port 1234`,
        String.raw`C:\Users\u\AppData\Roaming\npm\opencode.cmd models`,
        String.raw`node E:\projects\my-opencode\server.js`,
        "node unrelated.js",
      ]),
    ).toBe(2);
  });
});

describe("matchesModelId", () => {
  it("matches a full id or its tail, never a different model", () => {
    expect(
      matchesModelId("opencode-go/subq-savant-1.4-free", "opencode-go/subq-savant-1.4-free"),
    ).toBe(true);
    expect(matchesModelId("opencode-go/subq-savant-1.4-free", "subq-savant-1.4-free")).toBe(true);
    expect(matchesModelId("opencode-go/subq-savant-1.4-free", "iceman-free")).toBe(false);
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds and HTTP dates, and ignores nonsense", () => {
    expect(parseRetryAfter("30", 0)).toBe(30_000);
    expect(parseRetryAfter("1.5", 0)).toBe(1500);
    const now = Date.parse("Sat, 19 Dec 2026 12:00:00 GMT");
    expect(parseRetryAfter("Sat, 19 Dec 2026 12:00:30 GMT", now)).toBe(30_000);
    expect(parseRetryAfter("soon", now)).toBeUndefined();
    expect(parseRetryAfter(null, now)).toBeUndefined();
  });
});
