import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentEvent,
  agentEventToNewEvent,
  HOOK_RUN_NOTICE,
  HookRunData,
  type RunnerCommandName,
  type RunnerCommandOf,
  type RunnerCommandResult,
  type Session,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunnerPort } from "../src/services/runner-port";
import { HooksLoop } from "../src/services/sessions/hooks-loop";
import { until, wait } from "./support/checks-env";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

type Command = RunnerCommandOf<RunnerCommandName>;
type HookRunResult = RunnerCommandResult<"hook.run">;

const T = "t-root";

const passed = (output = "ok"): HookRunResult => ({
  exitCode: 0,
  timedOut: false,
  cancelled: false,
  durationMs: 250,
  output,
  truncated: false,
});

let env: GithubEnv;
let loop: HooksLoop;
let calls: Command[];
let script: HookRunResult[];
const logs: string[] = [];

beforeEach(() => {
  env = createGithubEnv();
  calls = [];
  script = [];
  logs.length = 0;
  const runner = {
    request: async (command: Command) => {
      calls.push(command);
      if (command.name === "hook.run") return script.shift() ?? passed();
      return { cancelled: false };
    },
  } as unknown as RunnerPort;
  loop = new HooksLoop({
    store: env.store,
    repo: env.repo,
    project: (id) => (id === env.githubProject.id ? env.githubProject : undefined),
    runnerOf: () => runner,
    log: (message) => logs.push(message),
  });
  loop.start();
});

afterEach(async () => {
  loop.stop();
  await env.close();
});

const agent = (sessionId: string, ...events: AgentEvent[]) =>
  env.store.append(events.map((e) => agentEventToNewEvent(sessionId, e)));

const newSession = (patch: Partial<Session> = {}): string => {
  const session = env.addSession({ status: "running", resumeToken: "thread-1", ...patch });
  agent(session.id, { type: "thread.started", thread: { id: T } });
  return session.id;
};

const toolDone = (sessionId: string, turnId: string, toolName = "Bash"): void => {
  agent(sessionId, {
    type: "item.completed",
    threadId: T,
    turnId,
    item: {
      id: `tool-${turnId}`,
      kind: "tool_call",
      toolKind: "command",
      toolName,
      command: "ls",
      status: "completed",
    },
  });
};

const turn = (sessionId: string, turnId: string, kind?: "compact"): void => {
  agent(
    sessionId,
    { type: "turn.started", threadId: T, turnId, ...(kind ? { kind } : {}) },
    { type: "turn.completed", threadId: T, turnId },
  );
};

const setProjectHooks = (hooks: unknown[]): void => {
  mkdirSync(join(env.githubProject.path, ".codeden"), { recursive: true });
  writeFileSync(
    join(env.githubProject.path, ".codeden", "project.json"),
    JSON.stringify({ hooks }),
  );
};

const cards = (sessionId: string): Array<{ level?: string; data: HookRunData }> => {
  const session = env.repo.find(sessionId)?.session;
  if (!session) return [];
  return env.repo
    .rootItems(session, ["notice"])
    .flatMap((item) =>
      item.kind === "notice" && item.code === HOOK_RUN_NOTICE
        ? [{ level: item.level, data: HookRunData.parse(item.data) }]
        : [],
    );
};

const hookRuns = () => calls.flatMap((c) => (c.name === "hook.run" ? [c.command] : []));

describe("event-driven project hooks (§9.1)", () => {
  it("runs a post_tool hook for a matching tool call and cards its result", async () => {
    setProjectHooks([{ event: "post_tool", command: "echo lint", matcher: "Bash" }]);
    const id = newSession();
    toolDone(id, "u1", "Bash");
    await until(() => cards(id).length === 1);
    expect(calls).toMatchObject([
      {
        name: "hook.run",
        sessionId: id,
        cwd: env.repo.find(id)?.session.cwd,
        command: "echo lint",
        timeoutMs: 60_000,
      },
    ]);
    expect(cards(id)[0]).toMatchObject({
      level: "info",
      data: { event: "post_tool", toolName: "Bash", status: "passed", exitCode: 0 },
    });

    // A tool the matcher doesn't select runs nothing.
    toolDone(id, "u1", "Edit");
    await wait(30);
    expect(hookRuns()).toEqual(["echo lint"]);
  });

  it("runs turn_end hooks after a root turn, but not after a compaction", async () => {
    setProjectHooks([{ event: "turn_end", command: "echo done", timeoutSec: 5 }]);
    const id = newSession();
    turn(id, "u1", "compact");
    await wait(30);
    expect(hookRuns()).toEqual([]);
    turn(id, "u2");
    await until(() => cards(id).length === 1);
    expect(calls).toMatchObject([{ name: "hook.run", command: "echo done", timeoutMs: 5_000 }]);
    expect(cards(id)[0]?.data).toMatchObject({ event: "turn_end", status: "passed" });
  });

  it("never runs hooks for read-only sessions", async () => {
    setProjectHooks([{ event: "post_tool", command: "echo nope" }]);
    const planning = newSession({ planMode: true });
    const readOnly = newSession({ autonomy: "read_only" });
    const pm = newSession({ role: "pm" });
    for (const id of [planning, readOnly, pm]) toolDone(id, "u1");
    await wait(50);
    expect(hookRuns()).toEqual([]);
  });

  it("reads hooks from the project folder, never the session's worktree", async () => {
    setProjectHooks([{ event: "post_tool", command: "from-project" }]);
    mkdirSync(join(env.dir, ".codeden"), { recursive: true });
    writeFileSync(
      join(env.dir, ".codeden", "project.json"),
      JSON.stringify({ hooks: [{ event: "post_tool", command: "from-worktree" }] }),
    );
    const id = newSession();
    toolDone(id, "u1");
    await until(() => cards(id).length === 1);
    expect(hookRuns()).toEqual(["from-project"]);
  });

  it("surfaces a failed hook as a warning card", async () => {
    script.push({ ...passed("boom"), exitCode: 2 });
    setProjectHooks([{ event: "post_tool", command: "bad" }]);
    const id = newSession();
    toolDone(id, "u1");
    await until(() => cards(id).length === 1);
    expect(cards(id)[0]).toMatchObject({
      level: "warning",
      data: { status: "failed", exitCode: 2, output: "boom" },
    });
  });
});
