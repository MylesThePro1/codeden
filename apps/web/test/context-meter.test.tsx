import type { Session, Usage } from "@codeden/contracts";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SessionContextChip } from "@/components/usage/context-chip";
import { sessions } from "@/lib/api/mock/fixtures/sessions";
import { contextReading } from "@/lib/context-usage";
import { emptyTranscript } from "@/lib/transcript/reducer";
import { useTranscriptsStore } from "@/stores/transcripts";
import { renderWithClient } from "./utils";

describe("contextReading", () => {
  it("shows nothing until both figures are reported", () => {
    expect(contextReading(null)).toBeNull();
    expect(contextReading({})).toBeNull();
    expect(contextReading({ contextTokens: 1000 })).toBeNull();
    expect(contextReading({ contextWindow: 200_000 })).toBeNull();
  });

  it("reads 0% as a real figure", () => {
    expect(contextReading({ contextTokens: 0, contextWindow: 200_000 })).toMatchObject({
      percent: 0,
      level: "ok",
    });
  });

  it("colours by level at 60% and 85%", () => {
    const at = (used: number) => contextReading({ contextTokens: used, contextWindow: 100 })?.level;
    expect(at(59)).toBe("ok");
    expect(at(60)).toBe("warning");
    expect(at(84)).toBe("warning");
    expect(at(85)).toBe("critical");
  });

  it("clamps over 100% and labels the figures", () => {
    expect(contextReading({ contextTokens: 250_000, contextWindow: 200_000 })).toMatchObject({
      percent: 100,
      level: "critical",
      label: "250K / 200K tokens",
    });
  });
});

const fixture = (id: string): Session => {
  const found = sessions.find((s) => s.id === id);
  if (!found) throw new Error(`no fixture session ${id}`);
  return found;
};

function withUsage(session: Session, usage: Usage | null) {
  useTranscriptsStore.setState({
    byId: { [session.id]: { ...emptyTranscript(session.id), usage } },
  });
}

describe("SessionContextChip", () => {
  afterEach(() => useTranscriptsStore.setState({ byId: {} }));

  it("shows the stored figure from the transcript snapshot, before any live event", () => {
    const pm = fixture("s-pm-storefront");
    useTranscriptsStore.getState().load({
      seq: 5,
      session: pm,
      threads: [],
      turns: [],
      items: [],
      earlierTurns: 0,
      usage: { contextTokens: 84_000, contextWindow: 200_000 },
    });
    renderWithClient(<SessionContextChip session={pm} />);
    expect(screen.getByTestId("session-context").textContent).toBe("Context 42%");
  });

  it("is hidden until the provider reports the context", () => {
    const pm = fixture("s-pm-storefront");
    withUsage(pm, { contextTokens: 1000 });
    renderWithClient(<SessionContextChip session={pm} />);
    expect(screen.queryByTestId("session-context")).toBeNull();
  });

  it("shows the percentage for a PM, with Compact now", async () => {
    const pm = { ...fixture("s-pm-storefront"), status: "idle" as const, resumeToken: "r1" };
    withUsage(pm, { contextTokens: 170_000, contextWindow: 200_000 });
    renderWithClient(<SessionContextChip session={pm} />);
    const chip = screen.getByTestId("session-context");
    expect(chip.textContent).toBe("Context 85%");
    expect(chip.dataset.level).toBe("critical");
    fireEvent.click(chip);
    expect(await screen.findByText(/170K \/ 200K tokens/)).toBeTruthy();
    const button = await screen.findByTestId("compact-now");
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables Compact now with its reason while a turn runs", async () => {
    const agent = {
      ...fixture("s-pm-storefront"),
      role: "agent" as const,
      status: "running" as const,
    };
    withUsage(agent, { contextTokens: 10_000, contextWindow: 200_000 });
    renderWithClient(<SessionContextChip session={agent} />);
    fireEvent.click(screen.getByTestId("session-context"));
    const button = await screen.findByTestId("compact-now");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("compact-blocked").textContent).toMatch(/running turn/);
  });
});
