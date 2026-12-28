import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BreakdownTable } from "@/components/usage/breakdown";
import { DailyChart, dayUsage } from "@/components/usage/daily-chart";
import { modelIdentity } from "@/lib/model-names";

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
