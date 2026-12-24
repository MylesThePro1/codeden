import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BreakdownTable } from "@/components/usage/breakdown";
import { DailyChart } from "@/components/usage/daily-chart";
import { modelParts } from "@/components/usage/format";

const series = (key: string, tokens: number, costUsd = 0) => ({
  key,
  label: key,
  tokens,
  costUsd,
  estimatedCostUsd: 0,
  turns: 1,
  sessions: 1,
  dailyTokens: [tokens],
  dailyCostUsd: [costUsd],
});
const report = (models: ReturnType<typeof series>[]) =>
  ({ days: ["2026-12-24"], series: { model: models }, totals: { costUsd: 0 } }) as never;
const small = "kilo/nvidia/nemotron-3.5-lightning:free";
const big = "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b";
const free = report([series(small, 25), series(big, 75)]);

it("splits a routed id into the model and who serves it", () => {
  expect(modelParts(small)).toEqual({ name: "nemotron-3.5-lightning", via: "Kilo" });
  expect(modelParts("Claude Opus 5.6")).toEqual({ name: "Claude Opus 5.6", via: null });
});

it("shares free models by tokens, largest first, without a cost column", () => {
  render(<BreakdownTable report={free} dimension="model" metric="tokens" />);
  const rows = screen.getAllByRole("row").map((r) => r.textContent);
  expect(rows[1]).toContain("nemotron-3.5-lightning-30b-a3bNVIDIA75%");
  expect(rows[2]).toContain("nemotron-3.5-lightningKilo25%");
  expect(screen.queryByText("Cost")).toBeNull();
});

it("draws one day as a bar whose parts open their sessions", () => {
  const drill = vi.fn();
  render(<DailyChart report={free} dimension="model" metric="tokens" onDrill={drill} />);
  fireEvent.click(screen.getByRole("button", { name: "nemotron-3.5-lightning (Kilo): 25" }));
  expect(drill).toHaveBeenCalledWith(expect.objectContaining({ day: "2026-12-24", key: small }));
});

it("says why the cost chart is empty", () => {
  render(<DailyChart report={free} dimension="model" metric="cost" />);
  expect(screen.getByText(/every model used here was free/)).toBeTruthy();
});
