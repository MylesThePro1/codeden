import type { RateLimitsResponse, RateLimitWindow } from "@codeden/contracts";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { RateLimitMeters } from "@/components/usage/rate-limits";

const now = "2026-12-27T22:40:00.000Z";
const limitsWith = (
  windows: RateLimitWindow[],
  billing: RateLimitsResponse["billing"] = {},
): RateLimitsResponse => ({ windows, warnPercent: 85, billing });

const estimated: RateLimitWindow = {
  provider: "opencode-go",
  windowId: "5h",
  label: "5-hour window",
  status: "ok",
  usedPercent: 30,
  usedPercentAt: now,
  resetsAt: "2026-12-28T03:10:00.000Z",
  observedAt: now,
  stale: false,
  estimated: true,
};

it("explains which providers can report readings and which are estimated or local-only", () => {
  render(<RateLimitMeters data={limitsWith([])} />);
  const text = screen.getByText(/No limit readings yet/).textContent ?? "";
  expect(text).toContain("OpenCode Go's 5-hour, weekly and monthly windows");
  expect(text).toContain("estimated from CodeDen's own usage records");
  expect(text).toContain("Capy, Freebuff, freecode, DeepAI and Freepi");
  expect(text).toContain("only when their tool reports a limit locally");
});

it("labels OpenCode Go's estimate from CodeDen's own records", () => {
  render(
    <RateLimitMeters
      data={limitsWith([
        estimated,
        { ...estimated, windowId: "weekly", label: "Weekly", usedPercent: 42 },
      ])}
    />,
  );
  expect(screen.getByText("OpenCode Go")).toBeTruthy();
  expect(screen.getAllByText("Estimate from CodeDen's own records")).toHaveLength(1);
  expect(screen.queryByText("Login type unknown")).toBeNull();
  expect(screen.getAllByTestId("limit-window")).toHaveLength(2);
  expect(screen.getAllByTestId("limit-window")[0]?.getAttribute("data-estimated")).toBe("true");
});

it("keeps provider-reported windows and their login type unlabelled", () => {
  const providerWindow: RateLimitWindow = {
    provider: "claude",
    windowId: "5h",
    label: "5-hour window",
    status: "ok",
    usedPercent: 42,
    usedPercentAt: now,
    resetsAt: "2026-12-28T01:00:00.000Z",
    observedAt: now,
    stale: false,
  };
  render(<RateLimitMeters data={limitsWith([providerWindow], { claude: "subscription" })} />);
  expect(screen.getByText("Claude")).toBeTruthy();
  expect(screen.getByText("Subscription login")).toBeTruthy();
  expect(screen.queryByText(/Estimate from CodeDen/)).toBeNull();
  expect(screen.getByTestId("limit-window").getAttribute("data-estimated")).toBeNull();
});
