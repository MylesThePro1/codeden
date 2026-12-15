import {
  type AgentEventOf,
  type NewEvent,
  type ProviderInfo,
  type RawEventEnvelope,
  type Session,
  Settings,
} from "@codeden/contracts";
import { FakeProvider, providerInfo } from "@codeden/providers";
import { describe, expect, it } from "vitest";
import { RoleLimitSwitch } from "../src/services/orchestration/role-limit-switch";
import type { FallbackPlan } from "../src/services/orchestration/role-sessions";
import { sampleSession } from "./helpers";

const T = "t-root";
const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const RESET = "2026-12-13T12:00:00.000Z";
const TS = "2026-12-13T10:00:00.000Z";

/**
 * The Fake provider listing two models: OpenCode is one provider id whose models are many
 * (`opencode/<model>`, `opencode-go/<model>`), so a limit on one model must not hide the other.
 */
class TwoModelFake extends FakeProvider {
  override models() {
    return [...super.models(), { id: "fake-2", label: "Fake 2", efforts: [] }];
  }
}

/** One model only: nothing to switch to. */
class OneModelFake extends FakeProvider {}

const provider = (fake: FakeProvider): ProviderInfo => providerInfo(fake);

function failedTurn(
  session: Session,
  error: AgentEventOf<"turn.failed">["error"],
): RawEventEnvelope {
  return {
    seq: 1,
    sessionId: session.id,
    type: "agent.turn.failed",
    payload: { type: "turn.failed", threadId: T, turnId: "u1", error },
    ts: TS,
  };
}

function setup(session: Session, models: FakeProvider = new TwoModelFake()) {
  const calls: FallbackPlan[] = [];
  const appended: NewEvent[] = [];
  const settings = Settings.parse({
    providers: {
      orchestrator: { provider: "fake" },
      pm: { provider: "fake" },
      agent: { provider: "fake" },
    },
  });
  const switcher = new RoleLimitSwitch({
    store: {
      append: (events) => {
        appended.push(...events);
        return [];
      },
    },
    repo: {
      find: (id) => (id === session.id ? { session, usage: null, startMeta: null } : undefined),
    },
    roles: {
      fallBack: async (_session, plan) => {
        calls.push(plan);
        return undefined;
      },
    },
    inbox: { put: (item) => item },
    projects: {
      get: () => {
        throw new Error("no project in this test");
      },
    },
    settings: { get: () => settings },
    runner: { providers: () => [provider(models)] },
    ready: async () => ["fake"],
    timezone: () => "UTC",
    now: () => NOW,
  });
  return { switcher, calls, appended };
}

const limited = { kind: "usage_limit" as const, message: "at its limit", retryAt: RESET };

describe("a usage limit moves a session to another model, not only another provider", () => {
  it("moves the orchestrator when its only provider has another model", async () => {
    const session: Session = {
      ...sampleSession,
      role: "orchestrator",
      provider: "fake",
      model: "fake-1",
      rootThreadId: T,
    };
    const { switcher, calls } = setup(session);
    switcher.onEvents([failedTurn(session, limited)]);
    await switcher.idle();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.provider).toBe("fake");
  });

  it("moves a PM the same way", async () => {
    const session: Session = {
      ...sampleSession,
      role: "pm",
      provider: "fake",
      model: "fake-1",
      rootThreadId: T,
    };
    const { switcher, calls } = setup(session);
    switcher.onEvents([failedTurn(session, limited)]);
    await switcher.idle();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.provider).toBe("fake");
  });

  it("moves an agent session too: agents, PMs and the orchestrator all move", async () => {
    const session: Session = {
      ...sampleSession,
      role: "agent",
      provider: "fake",
      model: "fake-1",
      rootThreadId: T,
    };
    const { switcher, calls } = setup(session);
    switcher.onEvents([failedTurn(session, limited)]);
    await switcher.idle();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.provider).toBe("fake");
  });

  it("doesn't retry the same model when the provider has no other one", async () => {
    const session: Session = {
      ...sampleSession,
      role: "orchestrator",
      provider: "fake",
      model: "fake-1",
      rootThreadId: T,
    };
    const { switcher, calls } = setup(session, new OneModelFake());
    switcher.onEvents([failedTurn(session, limited)]);
    await switcher.idle();
    expect(calls).toHaveLength(0);
  });

  it("doesn't switch on a sign-in error or a broken prompt", async () => {
    for (const kind of ["auth", "fatal"] as const) {
      const session: Session = {
        ...sampleSession,
        role: "orchestrator",
        provider: "fake",
        model: "fake-1",
        rootThreadId: T,
      };
      const { switcher, calls } = setup(session);
      switcher.onEvents([failedTurn(session, { kind, message: kind })]);
      await switcher.idle();
      expect(calls).toHaveLength(0);
    }
  });
});
