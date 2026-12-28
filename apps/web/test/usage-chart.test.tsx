import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BreakdownTable } from "@/components/usage/breakdown";
import { chartSeries, DailyChart, dayUsage } from "@/components/usage/daily-chart";
import { modelIdentity } from "@/lib/model-names";

const series = (key: string, tokens: number, costUsd = 0) => ({
  key,
  label: key,
  tokens,
  costUsd,
  estimatedCostUsd: 0,
  inputTokens: tokens,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  turns: 1,
  sessions: 1,
  dailyTokens: [tokens],
  dailyCostUsd: [costUsd],
  dailyInputTokens: [tokens],
  dailyOutputTokens: [0],
  dailyCacheReadTokens: [0],
  dailyCacheWriteTokens: [0],
});
const report = (models: ReturnType<typeof series>[]) =>
  ({ days: ["2026-12-24"], series: { model: models }, totals: { costUsd: 0 } }) as never;
const small = "kilo/nvidia/nemotron-3.5-lightning:free";
const big = "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b";
const free = report([series(small, 25), series(big, 75)]);

it("names a routed id by its model and who serves it, free as a flag", () => {
  const { name, service, free } = modelIdentity(small);
  expect({ name, service: service?.name, free }).toEqual({
    name: "Nemotron 3.5 Lightning",
    service: "Kilo",
    free: true,
  });
  expect(modelIdentity("Claude Opus 5.6").name).toBe("Claude Opus 5.6");
});

it("shares free models by tokens, largest first, without a cost column", () => {
  render(<BreakdownTable report={free} dimension="model" metric="tokens" />);
  const rows = screen.getAllByRole("row").map((r) => r.textContent);
  expect(rows[1]).toContain("Nemotron 3.5 Lightning 30B A3B75%");
  expect(rows[2]).toContain("Nemotron 3.5 Lightning25%");
  expect(screen.queryByText("Cost")).toBeNull();
});

it("draws one day as a bar whose parts open their sessions", () => {
  const drill = vi.fn();
  render(<DailyChart report={free} dimension="model" metric="tokens" onDrill={drill} />);
  fireEvent.click(screen.getByRole("button", { name: "Nemotron 3.5 Lightning (Kilo): 25" }));
  expect(drill).toHaveBeenCalledWith(expect.objectContaining({ day: "2026-12-24", key: small }));
});

it("says why the cost chart is empty", () => {
  render(<DailyChart report={free} dimension="model" metric="cost" />);
  expect(screen.getByText(/every model used here was free/)).toBeTruthy();
});

it("lists only what ran that day, biggest first, with Other opened up", () => {
  const other = {
    ...series("__other", 9),
    members: [
      { label: "quiet", dailyCostUsd: [0], dailyTokens: [0] },
      { label: "busy", dailyCostUsd: [0], dailyTokens: [90] },
    ],
  };
  const rows = dayUsage([series(small, 25), series("unused", 0), other] as never, 0, "tokens");
  expect(rows.map((r) => r.label)).toEqual(["busy", small]);
});

it("shows every model, sorted by the chosen measure, instead of folding a tail", () => {
  const models = [
    { ...series("cheap-heavy", 5000, 1), label: "Cheap Heavy" },
    { ...series("pricey-light", 100, 10), label: "Pricey Light" },
  ];
  const report = {
    days: ["2026-12-24"],
    series: { model: models },
    totals: { costUsd: 11 },
  } as never;
  render(<BreakdownTable report={report} dimension="model" metric="tokens" />);
  let rows = screen.getAllByRole("row").map((r) => r.textContent);
  expect(rows[1]).toContain("Cheap Heavy");
  cleanup();
  render(<BreakdownTable report={report} dimension="model" metric="cost" />);
  rows = screen.getAllByRole("row").map((r) => r.textContent);
  expect(rows[1]).toContain("Pricey Light");
});

it("shows input, cached and output tokens separately", () => {
  const model = {
    ...series("m", 6250),
    inputTokens: 1000,
    cacheReadTokens: 200,
    cacheWriteTokens: 50,
    outputTokens: 5000,
  };
  const report = {
    days: ["2026-12-24"],
    series: { model: [model] },
    totals: { costUsd: 0 },
  } as never;
  render(<BreakdownTable report={report} dimension="model" metric="tokens" />);
  const row = screen.getAllByRole("row")[1]?.textContent ?? "";
  expect(screen.getByText("Input")).toBeTruthy();
  expect(screen.getByText("Cached")).toBeTruthy();
  expect(screen.getByText("Output")).toBeTruthy();
  expect(row).toContain("1k");
  expect(row).toContain("250");
  expect(row).toContain("5k");
  expect(row).toContain("6k");
});

it("groups only a tiny chart tail that is never larger than a listed model each day", () => {
  const many = Array.from({ length: 17 }, (_, i) => series(`m${i}`, 1000 - i));
  expect(chartSeries(many as never, "tokens")).toHaveLength(17);
  const tiny = series("tiny", 1);
  const folded = chartSeries([...many.slice(0, 16), tiny] as never, "tokens");
  expect(folded.map((s) => s.key)).toContain("__other");
  expect(folded.at(-1)?.members?.map((m) => m.label)).toEqual(["tiny"]);

  const multi = (key: string, values: number[]) => ({
    ...series(key, values[0] ?? 0),
    tokens: values.reduce((a, b) => a + b, 0),
    dailyTokens: values,
    dailyInputTokens: values,
    dailyOutputTokens: values.map(() => 0),
    dailyCacheReadTokens: values.map(() => 0),
    dailyCacheWriteTokens: values.map(() => 0),
  });
  const listed = Array.from({ length: 16 }, (_, i) => multi(`big${i}`, [1, 10_000]));
  const spike = multi("spike", [2, 0]);
  const kept = chartSeries([...listed, spike] as never, "tokens");
  expect(kept.map((s) => s.key)).toContain("spike");
  expect(kept.map((s) => s.key)).not.toContain("__other");
});
