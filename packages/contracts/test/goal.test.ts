import { describe, expect, it } from "vitest";
import {
  EventEnvelope,
  GOAL_VERIFY_NOTICE,
  GoalVerifyData,
  goalContinueMessage,
  Item,
  newSessionGoal,
  parseGoalVerdict,
  Session,
  SessionGoal,
  StartSessionRequest,
  TurnKind,
  UpdateSessionRequest,
  UserInput,
  verdictBlockedByEvidence,
} from "../src";
import { sampleSession } from "./fixtures";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const now = "2026-12-15T10:00:00.000Z";

describe("verified goal contracts (#85)", () => {
  it("carries a goal on the session, with its caps defaulted when set", () => {
    const goal = newSessionGoal({ objective: "Get the tests passing" }, now);
    expect(goal).toEqual({
      objective: "Get the tests passing",
      state: "active",
      round: 0,
      maxRounds: 5,
      tokenBudget: 250_000,
      tokensSpent: 0,
      startedAt: now,
    });
    expect(roundTrip(SessionGoal, goal)).toEqual(goal);
    expect(roundTrip(Session, { ...sampleSession, goal }).goal).toEqual(goal);
    expect(roundTrip(Session, sampleSession).goal).toBeUndefined();
    expect(Session.safeParse({ ...sampleSession, goal: { ...goal, maxRounds: 51 } }).success).toBe(
      false,
    );
    expect(
      Session.safeParse({ ...sampleSession, goal: { ...goal, state: "running" } }).success,
    ).toBe(false);
    expect(Session.safeParse({ ...sampleSession, goal: { ...goal, tokenBudget: 0 } }).success).toBe(
      false,
    );
  });

  it("sets a goal at start and with PATCH, and pauses/resumes/stops it there", () => {
    const start = roundTrip(StartSessionRequest, {
      projectId: "p1",
      goal: { objective: "Ship it", tokenBudget: 10_000, maxRounds: 2 },
    });
    expect(start.goal).toEqual({ objective: "Ship it", tokenBudget: 10_000, maxRounds: 2 });
    expect(
      StartSessionRequest.safeParse({ projectId: "p1", goal: { objective: "x", maxRounds: 0 } })
        .success,
    ).toBe(false);
    expect(roundTrip(UpdateSessionRequest, { goal: { objective: "Ship it" } })).toEqual({
      goal: { objective: "Ship it" },
    });
    expect(roundTrip(UpdateSessionRequest, { goalState: "paused" })).toEqual({
      goalState: "paused",
    });
    expect(UpdateSessionRequest.safeParse({}).success).toBe(false);
  });

  it("marks the goal loop's own message with its round, and its turns as goal turns", () => {
    const input = roundTrip(UserInput, { text: "next", from: "codeden", goalRound: 2 });
    expect(input.goalRound).toBe(2);
    expect(UserInput.safeParse({ text: "x", goalRound: 0 }).success).toBe(false);
    expect(TurnKind.options).toEqual(["work", "compact", "goal"]);
  });

  it("parses only a strict JSON verdict — prose never passes", () => {
    expect(parseGoalVerdict('{"met":true,"reason":"evidence shows it"}', now)).toEqual({
      met: true,
      reason: "evidence shows it",
      at: now,
    });
    expect(
      parseGoalVerdict(
        'Done! Everything works.\n{"met":false,"reason":"no tests","nextStep":"Add tests"}',
        now,
      ),
    ).toMatchObject({ met: false, nextStep: "Add tests" });
    expect(parseGoalVerdict("The objective is met, trust me.", now)).toBeNull();
    expect(parseGoalVerdict('{"met":"yes"}', now)).toBeNull();
    expect(parseGoalVerdict(null, now)).toBeNull();
  });

  it("blocks a met verdict that open todos, empty evidence or a non-green check contradict", () => {
    const verdict = { met: true, reason: "looks done", at: now };
    expect(verdictBlockedByEvidence(verdict, { changedFiles: [], checks: [], openTodos: [] })).toBe(
      true,
    );
    expect(
      verdictBlockedByEvidence(verdict, {
        changedFiles: ["src/a.ts (+1/-0)"],
        checks: [],
        openTodos: [],
      }),
    ).toBe(false);
    expect(
      verdictBlockedByEvidence(verdict, {
        changedFiles: ["src/a.ts (+1/-0)"],
        checks: [],
        openTodos: ["write tests"],
      }),
    ).toBe(true);
    // Fail-closed completion: any check that is not `passed` in the evidence set blocks,
    // however confident the verifier is.
    for (const status of ["failed", "timed_out", "cancelled", "pending", "running"]) {
      expect(
        verdictBlockedByEvidence(verdict, {
          changedFiles: ["src/a.ts (+1/-0)"],
          checks: [{ command: "pnpm test", status }],
          openTodos: [],
        }),
      ).toBe(true);
    }
    // Green checks in evidence are evidence on their own; no check run at all does not
    // block when changed files show the work.
    expect(
      verdictBlockedByEvidence(verdict, {
        changedFiles: [],
        checks: [{ command: "pnpm test", status: "passed" }],
        openTodos: [],
      }),
    ).toBe(false);
    expect(
      verdictBlockedByEvidence(
        { ...verdict, met: false },
        { changedFiles: [], checks: [], openTodos: ["x"] },
      ),
    ).toBe(false);
  });

  it("words the continue message and the verify card", () => {
    const goal = newSessionGoal({ objective: "Ship it", maxRounds: 2, tokenBudget: 1000 }, now);
    const message = goalContinueMessage(
      goal,
      { met: false, reason: "src/b.ts is untouched", nextStep: "Edit src/b.ts", at: now },
      1,
      250,
    );
    expect(message).toContain("round 1 of 2, 250 of 1000 tokens spent");
    expect(message).toContain("Next step: Edit src/b.ts");

    const data = {
      outcome: "complete" as const,
      round: 1,
      maxRounds: 2,
      tokensSpent: 250,
      tokenBudget: 1000,
      changedFiles: ["src/a.ts (+3/-1)"],
      checks: [{ command: "pnpm test", status: "passed" }],
      openTodos: [],
    };
    expect(roundTrip(GoalVerifyData, data)).toEqual(data);
    const item = roundTrip(Item, {
      id: "goal-t1",
      kind: "notice",
      status: "completed",
      level: "info",
      code: GOAL_VERIFY_NOTICE,
      message: "Goal complete",
      data,
    });
    expect(item.kind === "notice" && GoalVerifyData.parse(item.data).outcome).toBe("complete");
  });

  it("records goal events in the persisted log", () => {
    const goal = newSessionGoal({ objective: "Ship it" }, now);
    const base = { seq: 7, sessionId: "s1", ts: now };
    const set = roundTrip(EventEnvelope, {
      ...base,
      type: "goal.set",
      payload: { sessionId: "s1", goal },
    });
    expect(set.type).toBe("goal.set");
    const verified = roundTrip(EventEnvelope, {
      ...base,
      type: "goal.verified",
      payload: {
        sessionId: "s1",
        goal,
        verdict: { met: false, reason: "not yet", nextStep: "Edit src/a.ts", at: now },
      },
    });
    expect(verified.type).toBe("goal.verified");
    const spent = roundTrip(EventEnvelope, {
      ...base,
      type: "goal.budget_spent",
      payload: { sessionId: "s1", goal, reason: "token budget spent" },
    });
    expect(spent.type).toBe("goal.budget_spent");
    const completed = roundTrip(EventEnvelope, {
      ...base,
      type: "goal.completed",
      payload: { sessionId: "s1", goal: { ...goal, state: "complete" } },
    });
    expect(completed.type).toBe("goal.completed");
    const failed = roundTrip(EventEnvelope, {
      ...base,
      type: "goal.failed",
      payload: { sessionId: "s1", goal: { ...goal, state: "failed" }, reason: "no usable verdict" },
    });
    expect(failed.type).toBe("goal.failed");
  });
});
