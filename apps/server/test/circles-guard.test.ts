import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentEvent,
  agentEventToNewEvent,
  type ProjectConfigFile,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readProjectConfig } from "../src/services/projects/project-config";
import {
  CHURN_EDITS,
  CIRCLE_FAILURES,
  circlesMessage,
  MAX_CONSECUTIVE_NUDGES,
  normalizeCommand,
  redirectMessage,
  TurnTracker,
} from "../src/services/sessions/circles";
import { CirclesGuard } from "../src/services/sessions/circles-guard";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

const T = "t-root";

let env: GithubEnv;
let sends: UserInput[];
let steers: UserInput[];
let interrupts: string[];
let logs: string[];
let guard: CirclesGuard;

interface GuardOptions {
  /** Whether the session's provider reports the steer capability. */
  canSteer?: boolean;
  /** Make the mid-turn steer fail (a provider that refuses, a lost turn, ...). */
  steerFails?: boolean;
  /** A message waits for the session or is on its way to it. */
  pendingMessage?: boolean;
  /** The project's `.codeden/project.json`, read live. */
  projectConfig?: (projectId: string) => ProjectConfigFile | null;
}

const makeGuard = (options: GuardOptions = {}) =>
  new CirclesGuard({
    store: env.store,
    repo: env.repo,
    send: async (_id, input) => {
      sends.push(input);
    },
    steer: async (_id, input) => {
      if (options.steerFails) throw new Error("provider refused the steer");
      steers.push(input);
    },
    canSteer: () => options.canSteer ?? false,
    interrupt: async (id) => {
      interrupts.push(id);
    },
    hasPendingMessage: () => options.pendingMessage ?? false,
    ...(options.projectConfig ? { projectConfig: options.projectConfig } : {}),
    log: (m) => logs.push(m),
  });

beforeEach(() => {
  env = createGithubEnv();
  sends = [];
  steers = [];
  interrupts = [];
  logs = [];
  guard = makeGuard();
  guard.start();
});

afterEach(async () => {
  guard.stop();
  await env.close();
});

const append = (sessionId: string, ...events: AgentEvent[]) =>
  env.store.append(events.map((e) => agentEventToNewEvent(sessionId, e)));

/** A new agent session whose root thread is `T`, ready for its first turn. */
const newSession = (patch: Parameters<GithubEnv["addSession"]>[0] = {}) => {
  const s = env.addSession({ status: "idle", rootThreadId: T, ...patch });
  append(s.id, { type: "thread.started", thread: { id: T } });
  return s.id;
};

const started = (id: string, turnId: string) =>
  append(id, { type: "turn.started", threadId: T, turnId });

const cmd = (id: string, turnId: string, n: number, command: string, exitCode: number) =>
  append(id, {
    type: "item.completed",
    threadId: T,
    turnId,
    item: {
      id: `c${n}`,
      kind: "tool_call",
      status: "completed",
      toolName: "Bash",
      toolKind: "command",
      command,
      exitCode,
    },
  });

const edit = (id: string, turnId: string, n: number, path: string) =>
  append(id, {
    type: "item.completed",
    threadId: T,
    turnId,
    item: {
      id: `e${n}`,
      kind: "tool_call",
      status: "completed",
      toolName: "Edit",
      toolKind: "file_edit",
      changes: [{ path, change: "modify" }],
    },
  });

const ended = (
  id: string,
  turnId: string,
  type: "turn.completed" | "turn.interrupted" | "turn.failed" = "turn.completed",
) => {
  if (type === "turn.failed") {
    append(id, {
      type: "turn.failed",
      threadId: T,
      turnId,
      error: { message: "provider went away", kind: "fatal" },
    });
    return;
  }
  if (type === "turn.interrupted") {
    append(id, { type: "turn.interrupted", threadId: T, turnId, reason: "user" });
    return;
  }
  append(id, { type: "turn.completed", threadId: T, turnId });
};

const card = (id: string, turnId: string) =>
  env.repo.item(id, `circles-${turnId}`)?.item as
    | { kind: "notice"; code?: string; level: string; message: string }
    | undefined;

const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await wait();
  }
}

describe("circles detector (pure)", () => {
  it("fires a circle only after consecutive failures of one command, and once per command", () => {
    const t = new TurnTracker();
    expect(t.circle("pnpm test")).toBeUndefined();
    expect(t.circle("pnpm test")).toBeUndefined();
    const v = t.circle("pnpm test");
    expect(v).toMatchObject({ kind: "circle", command: "pnpm test", failures: 3 });
    expect(t.circle("pnpm test")).toBeUndefined(); // already fired
  });

  it("a passing run resets the streak; other commands between failures do not", () => {
    const t = new TurnTracker();
    t.circle("pnpm test");
    t.circle("pnpm test");
    t.passed("pnpm test");
    t.circle("pnpm test");
    t.circle("pnpm test");
    expect(t.circle("pnpm test")).toMatchObject({ failures: 3 });
  });

  it("the verdict's count is the current streak, not the turn's total failures", () => {
    const t = new TurnTracker();
    t.circle("pnpm test");
    t.circle("pnpm test");
    t.passed("pnpm test");
    t.circle("pnpm test");
    t.circle("pnpm test");
    expect(t.circle("pnpm test")?.failures).toBe(3);
    expect(t.circle("pnpm test")?.failures).toBeUndefined(); // already fired
    expect(t.verdicts()).toEqual([{ kind: "circle", command: "pnpm test", failures: 3 }]);
  });

  it("treats differently spaced commands as the same", () => {
    const t = new TurnTracker();
    t.circle("pnpm  test");
    t.circle("pnpm test");
    expect(t.circle("  pnpm test ")).toMatchObject({ command: "pnpm test" });
    expect(normalizeCommand(" pnpm   test ")).toBe("pnpm test");
  });

  it("fires churn once per file at the threshold", () => {
    const t = new TurnTracker();
    for (let i = 1; i < CHURN_EDITS; i++) expect(t.edited("src/a.ts")).toBeUndefined();
    expect(t.edited("src/a.ts")).toMatchObject({
      kind: "churn",
      path: "src/a.ts",
      edits: CHURN_EDITS,
    });
    expect(t.edited("src/a.ts")).toBeUndefined();
    expect(t.edited("src/b.ts")).toBeUndefined();
  });

  it("builds the card and redirect messages", () => {
    expect(circlesMessage([])).toBeNull();
    const text = circlesMessage([
      { kind: "circle", command: "pnpm test", failures: 3 },
      { kind: "churn", path: "src/a.ts", edits: 6 },
    ]);
    expect(text).toContain("`pnpm test` failed 3 times");
    expect(text).toContain("`src/a.ts` was edited 6 times");
    expect(redirectMessage([{ kind: "circle", command: "pnpm test", failures: 3 }])).toContain(
      "Change one thing at a time",
    );
  });
});

describe("circles guard", () => {
  it("stops the turn at the third failure of one command and sends the redirect", {
    timeout: 20_000,
  }, async () => {
    const id = newSession();
    started(id, "u1");
    cmd(id, "u1", 1, "pnpm build", 0);
    cmd(id, "u1", 2, "pnpm test", 1);
    cmd(id, "u1", 3, "pnpm lint", 1);
    cmd(id, "u1", 4, "pnpm test", 1);
    cmd(id, "u1", 5, "pnpm lint", 1);
    cmd(id, "u1", 6, "pnpm test", 1);
    await until(() => card(id, "u1") !== undefined);
    expect(card(id, "u1")).toMatchObject({ code: "circles", level: "warning" });
    expect(card(id, "u1")?.message).toContain("`pnpm test` failed 3 times");
    await until(() => interrupts.length === 1);
    expect(interrupts).toEqual([id]);
    // The turn ends stopped by the guard: the redirect goes out as CodeDen's own message.
    ended(id, "u1", "turn.interrupted");
    await until(() => sends.length === 1);
    const [redirect] = sends;
    expect(redirect).toMatchObject({ from: "codeden" });
    expect(redirect?.text).toContain("`pnpm test` failed 3 times");
    expect(redirect?.text).toContain("Change one thing at a time");
  });

  it("fires at the project's circles thresholds from .codeden/project.json", async () => {
    const file = join(env.githubProject.path, ".codeden", "project.json");
    mkdirSync(join(env.githubProject.path, ".codeden"), { recursive: true });
    writeFileSync(file, JSON.stringify({ circles: { failures: 5 } }));
    guard.stop();
    guard = makeGuard({
      projectConfig: () => readProjectConfig(env.githubProject.path),
    });
    guard.start();
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= 4; n++) cmd(id, "u1", n, "pnpm test", 1);
    await wait(20);
    expect(card(id, "u1")).toBeUndefined();
    expect(interrupts).toEqual([]);
    cmd(id, "u1", 5, "pnpm test", 1);
    await until(() => card(id, "u1") !== undefined);
    expect(card(id, "u1")?.message).toContain("`pnpm test` failed 5 times");
    await until(() => interrupts.length === 1);
    ended(id, "u1", "turn.interrupted");
  });

  it("leaves an honest edit-test cycle alone", async () => {
    const id = newSession();
    started(id, "u1");
    cmd(id, "u1", 1, "pnpm test", 1);
    cmd(id, "u1", 2, "pnpm test", 1);
    cmd(id, "u1", 3, "pnpm test", 0);
    cmd(id, "u1", 4, "pnpm test", 1);
    cmd(id, "u1", 5, "pnpm test", 1);
    cmd(id, "u1", 6, "pnpm test", 0);
    ended(id, "u1");
    await wait(20);
    expect(card(id, "u1")).toBeUndefined();
    expect(interrupts).toEqual([]);
    expect(sends).toEqual([]);
  });

  it("cards churn without stopping the turn, and redirects at its end", async () => {
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= CHURN_EDITS; n++) edit(id, "u1", n, "src/spiral.ts");
    await until(() => card(id, "u1") !== undefined);
    expect(card(id, "u1")?.message).toContain("`src/spiral.ts` was edited 6 times");
    expect(interrupts).toEqual([]);
    ended(id, "u1");
    await until(() => sends.length === 1);
    const [churnNudge] = sends;
    expect(churnNudge?.text).toContain("`src/spiral.ts` was edited 6 times");
  });

  it("never sends more than three redirects in a row, and a clean turn resets the count", async () => {
    const id = newSession();
    for (let turn = 1; turn <= MAX_CONSECUTIVE_NUDGES + 1; turn++) {
      const turnId = `u${turn}`;
      started(id, turnId);
      for (let n = 0; n < CIRCLE_FAILURES; n++) cmd(id, turnId, n + 1, "pnpm test", 1);
      ended(id, turnId, "turn.interrupted");
      if (turn <= MAX_CONSECUTIVE_NUDGES) await until(() => sends.length === turn);
    }
    expect(sends).toHaveLength(MAX_CONSECUTIVE_NUDGES);
    // A turn that fires nothing resets the count: the next circle is redirected again.
    started(id, "clean");
    ended(id, "clean");
    await wait(20);
    started(id, "u9");
    for (let n = 0; n < CIRCLE_FAILURES; n++) cmd(id, "u9", n + 1, "pnpm test", 1);
    ended(id, "u9", "turn.interrupted");
    await until(() => sends.length === MAX_CONSECUTIVE_NUDGES + 1);
  });

  it("cards a failed turn but leaves the redirect to the failure's own rail", async () => {
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= CIRCLE_FAILURES; n++) cmd(id, "u1", n, "pnpm test", 1);
    await until(() => interrupts.length === 1);
    ended(id, "u1", "turn.failed");
    await wait(20);
    expect(card(id, "u1")).toBeDefined();
    expect(sends).toEqual([]);
  });

  it("ignores PM sessions, child threads and unreported exit codes", async () => {
    const pm = newSession({ role: "pm" });
    started(pm, "p1");
    for (let n = 1; n <= CIRCLE_FAILURES; n++) cmd(pm, "p1", n, "gh pr list", 1);
    ended(pm, "p1");
    const child = newSession();
    append(child, { type: "thread.started", thread: { id: "t-child" } });
    started(child, "c1");
    // The child turn runs on its own thread: point the events at it.
    const childTurn = (fn: () => void) => fn();
    append(child, {
      type: "item.completed",
      threadId: "t-child",
      turnId: "c1",
      item: {
        id: "cc1",
        kind: "tool_call",
        status: "completed",
        toolName: "Bash",
        toolKind: "command",
        command: "pnpm test",
        exitCode: 1,
      },
    });
    childTurn(() => append(child, { type: "turn.completed", threadId: "t-child", turnId: "c1" }));
    const root = newSession();
    started(root, "u1");
    append(root, {
      type: "item.completed",
      threadId: T,
      turnId: "u1",
      item: {
        id: "nc1",
        kind: "tool_call",
        status: "completed",
        toolName: "Bash",
        toolKind: "command",
        command: "pnpm test",
        exitCode: null,
      },
    });
    ended(root, "u1");
    await wait(20);
    expect(card(pm, "p1")).toBeUndefined();
    expect(card(child, "c1")).toBeUndefined();
    expect(card(root, "u1")).toBeUndefined();
    expect(interrupts).toEqual([]);
    expect(sends).toEqual([]);
  });

  it("reports nothing for a session with no root thread yet", async () => {
    const s = env.addSession({ status: "idle", rootThreadId: null });
    started(s.id, "u1");
    for (let n = 1; n <= CIRCLE_FAILURES; n++) cmd(s.id, "u1", n, "pnpm test", 1);
    ended(s.id, "u1");
    await wait(20);
    expect(sends).toEqual([]);
  });

  it("carries no state across a restart (stop clears the turns)", async () => {
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= CIRCLE_FAILURES; n++) cmd(id, "u1", n, "pnpm test", 1);
    await until(() => interrupts.length === 1);
    guard.stop();
    ended(id, "u1");
    await wait(20);
    expect(sends).toEqual([]);
  });
});

describe("circles guard (steer)", () => {
  const withSteer = (options: GuardOptions) => {
    guard.stop();
    guard = makeGuard({ canSteer: true, ...options });
    guard.start();
  };

  it("steers the churn redirect mid-turn and keeps the turn running", async () => {
    withSteer({});
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= CHURN_EDITS; n++) edit(id, "u1", n, "src/spiral.ts");
    await until(() => steers.length === 1);
    const [steer] = steers;
    expect(steer).toMatchObject({ from: "codeden" });
    expect(steer?.text).toContain("CodeDen stepped into this turn");
    expect(steer?.text).toContain("`src/spiral.ts` was edited 6 times");
    expect(steer?.text).toContain("Change one thing at a time");
    // The turn keeps running, and the turn's end sends nothing more: delivered once.
    expect(interrupts).toEqual([]);
    ended(id, "u1");
    await wait(20);
    expect(card(id, "u1")).toMatchObject({ status: "completed" });
    expect(sends).toEqual([]);
  });

  it("steers the circle redirect before the interrupt, and sends nothing at the turn's end", async () => {
    withSteer({});
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= CIRCLE_FAILURES; n++) cmd(id, "u1", n, "pnpm test", 1);
    await until(() => interrupts.length === 1);
    await until(() => steers.length === 1);
    expect(steers[0]?.text).toContain("`pnpm test` failed 3 times");
    ended(id, "u1", "turn.interrupted");
    await wait(20);
    expect(sends).toEqual([]);
  });

  it("falls back to the end-of-turn send when the steer fails", async () => {
    withSteer({ steerFails: true });
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= CIRCLE_FAILURES; n++) cmd(id, "u1", n, "pnpm test", 1);
    await until(() => interrupts.length === 1);
    ended(id, "u1", "turn.interrupted");
    await until(() => sends.length === 1);
    expect(logs.join(" ")).toContain("steer");
    const [redirect] = sends;
    expect(redirect).toMatchObject({ from: "codeden" });
    expect(redirect?.text).toContain("CodeDen stopped this turn");
  });

  it("a provider without the steer capability keeps the end-of-turn redirect", async () => {
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= CHURN_EDITS; n++) edit(id, "u1", n, "src/spiral.ts");
    await until(() => card(id, "u1") !== undefined);
    ended(id, "u1");
    await until(() => sends.length === 1);
    expect(steers).toEqual([]);
    expect(interrupts).toEqual([]);
  });

  it("counts a steered redirect against the nudge cap", async () => {
    withSteer({});
    const id = newSession();
    for (let turn = 1; turn <= MAX_CONSECUTIVE_NUDGES + 1; turn++) {
      const turnId = `u${turn}`;
      started(id, turnId);
      for (let n = 1; n <= CHURN_EDITS; n++) edit(id, turnId, n, "src/spiral.ts");
      if (turn <= MAX_CONSECUTIVE_NUDGES) await until(() => steers.length === turn);
      ended(id, turnId);
      await wait(20);
    }
    expect(steers).toHaveLength(MAX_CONSECUTIVE_NUDGES);
    expect(sends).toEqual([]);
  });

  it("a pending message holds the steer back with the end-of-turn send", async () => {
    withSteer({ pendingMessage: true });
    const id = newSession();
    started(id, "u1");
    for (let n = 1; n <= CHURN_EDITS; n++) edit(id, "u1", n, "src/spiral.ts");
    await until(() => card(id, "u1") !== undefined);
    ended(id, "u1");
    await wait(20);
    expect(steers).toEqual([]);
    expect(sends).toEqual([]);
  });
});
