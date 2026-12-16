import {
  type AgentEvent,
  agentEventToNewEvent,
  CHECK_RUN_NOTICE,
  defaultSettings,
  GoalVerifyData,
  type ItemOf,
  newSessionGoal,
  type ProviderInfo,
  type RunnerCommandName,
  type RunnerCommandOf,
  type SessionGoal,
  type SetSessionGoal,
  type UserInput,
} from "@codeden/contracts";
import type { ProjectService } from "../../src/services/projects/project-service";
import type { RunnerPort } from "../../src/services/runner-port";
import { GoalLoop } from "../../src/services/sessions/goal-loop";
import { Outbox } from "../../src/services/sessions/outbox";
import {
  SessionService,
  type SessionServiceDeps,
} from "../../src/services/sessions/session-service";
import type { UtilityService } from "../../src/services/utility";
import type { SettingsStore } from "../../src/settings-store";
import { createGithubEnv, type GithubEnv } from "./github-env";

/**
 * Verified Goal mode (#85) over a real database and `SessionService`, with a scripted
 * runner: every `session.send` runs one scripted turn (the next `queuedTurns` spec, or a
 * plain file-changing turn), and the utility model answers the verifier from `verdicts`.
 * A turn spec carries only what becomes evidence (changed files, checks, todos, usage)
 * plus optional prose and an open approval, so tests can prove prose never passes.
 */

export const T = "t-root";

export interface TurnSpec {
  prose?: string;
  files?: Array<{ path: string; additions?: number; deletions?: number }>;
  checks?: Array<{ command: string; status: string }>;
  todos?: string[];
  usage?: { inputTokens?: number; outputTokens?: number };
  /** A deferred `ask_user` question left open at turn end (it outlives its turn). */
  openQuestion?: boolean;
}

export const user = (text: string): UserInput => ({ text, attachments: [] });

const fakeProvider = (training: "may-train" | "no-train"): ProviderInfo => ({
  id: "fake",
  displayName: "Fake",
  models: [
    {
      id: "util-1",
      label: "Utility One",
      efforts: [],
      dataPolicy: { training, retention: "unknown", source: null, checkedAt: null },
    },
  ],
  capabilities: {
    resume: true,
    steer: false,
    interrupt: true,
    approvals: false,
    userQuestions: false,
    subagents: false,
    rollback: false,
    fork: false,
    images: false,
    planMode: false,
    reasoningEffort: false,
    mcp: false,
    skills: false,
    compact: true,
  },
});

export interface UtilityCall {
  job: string;
  system: string;
  prompt: string;
  /** Whether the checks loop was (scripted as) running checks when the verifier was called. */
  checksRunning?: boolean;
}

export interface GoalEnv {
  env: GithubEnv;
  sessions: SessionService;
  loop: GoalLoop;
  calls: RunnerCommandOf<RunnerCommandName>[];
  /** Verifier answers in order (JSON strings); the last repeats, then a default hangs on. */
  verdicts: string[];
  utilityCalls: UtilityCall[];
  /** Turn specs the runner runs for the next messages it is handed, in order. */
  queuedTurns: TurnSpec[];
  /** Providers the utility rail sees; swap to make the verifier may-train. */
  providersList: ProviderInfo[];
  /** When set, the factory daily budget reads as spent with this reason. */
  factoryReason: string | null;
  /** Scripted checks-loop state: verify defers while true. */
  checksRunning: boolean;
  /** Server log lines the goal loop wrote (the #81 verifier audit). */
  logs: string[];
  turnCount: () => number;
  /** Run one scripted turn now (the user's own first turn). */
  turn: (sessionId: string, input: UserInput, spec?: TurnSpec) => string;
  /** Close the session's open question (as if the user answered it). */
  closeQuestion: (sessionId: string) => void;
  newSession: (goal?: SetSessionGoal) => string;
  goal: (sessionId: string) => SessionGoal | undefined;
  card: (
    sessionId: string,
    turnId: string,
  ) => { item: ItemOf<"notice">; data: GoalVerifyData } | undefined;
  sends: () => UserInput[];
  close: () => Promise<void>;
}

export const verdict = (met: boolean, reason: string, nextStep?: string): string =>
  JSON.stringify(nextStep ? { met, reason, nextStep } : { met, reason });

export function createGoalEnv(): GoalEnv {
  const env = createGithubEnv();
  const calls: RunnerCommandOf<RunnerCommandName>[] = [];
  const verdicts: string[] = [];
  const utilityCalls: UtilityCall[] = [];
  const queuedTurns: TurnSpec[] = [];
  let providersList: ProviderInfo[] = [fakeProvider("no-train")];
  let factoryReason: string | null = null;
  let checksRunning = false;
  const logs: string[] = [];
  let turnNo = 0;

  const settings = defaultSettings();
  settings.utilityModel.provider = "fake";
  settings.utilityModel.model = "util-1";

  const agent = (sessionId: string, ...events: AgentEvent[]) =>
    env.store.append(events.map((e) => agentEventToNewEvent(sessionId, e)));

  const turn = (sessionId: string, input: UserInput, spec: TurnSpec = {}): string => {
    const turnId = `u${++turnNo}`;
    const events: AgentEvent[] = [
      // Like the runner: a goal continue message starts a `goal` turn.
      {
        type: "turn.started",
        threadId: T,
        turnId,
        ...(input.goalRound !== undefined ? { kind: "goal" as const } : {}),
      },
      {
        type: "item.completed",
        threadId: T,
        turnId,
        item: { id: `msg-${turnId}`, kind: "user_message", status: "completed", input },
      },
    ];
    if (spec.files?.length) {
      events.push({
        type: "item.completed",
        threadId: T,
        turnId,
        item: {
          id: `edit-${turnId}`,
          kind: "tool_call",
          toolKind: "file_edit",
          toolName: "Edit",
          status: "completed",
          changes: spec.files.map((f) => ({
            path: f.path,
            change: "modify" as const,
            ...(f.additions !== undefined ? { additions: f.additions } : {}),
            ...(f.deletions !== undefined ? { deletions: f.deletions } : {}),
          })),
        },
      });
    }
    if (spec.checks?.length) {
      events.push({
        type: "item.completed",
        threadId: T,
        turnId,
        item: {
          id: `checks-${turnId}`,
          kind: "notice",
          status: "completed",
          level: "info",
          code: CHECK_RUN_NOTICE,
          message: "checks",
          data: {
            round: 0,
            maxRounds: 3,
            outcome: "passed",
            checks: spec.checks.map((c) => ({
              command: c.command,
              status: c.status,
              exitCode: c.status === "passed" ? 0 : 1,
            })),
          },
        },
      });
    }
    if (spec.todos) {
      events.push({
        type: "item.completed",
        threadId: T,
        turnId,
        item: {
          id: `todos-${turnId}`,
          kind: "todo_list",
          status: "completed",
          todos: spec.todos.map((text) => ({ text, status: "pending" as const })),
        },
      });
    }
    if (spec.openQuestion) {
      events.push({
        type: "item.started",
        threadId: T,
        turnId,
        item: {
          id: `question-${turnId}`,
          kind: "user_question",
          status: "in_progress",
          requestId: `req-${turnId}`,
          deferred: true,
          questions: [
            {
              id: "q1",
              question: "Which approach?",
              options: [],
              multiSelect: false,
              allowFreeText: false,
            },
          ],
        },
      });
    }
    events.push({
      type: "item.completed",
      threadId: T,
      turnId,
      item: {
        id: `assistant-${turnId}`,
        kind: "assistant_message",
        status: "completed",
        text: spec.prose ?? "Done, everything is finished and perfect.",
      },
    });
    if (spec.usage) {
      events.push({ type: "usage.updated", threadId: T, turnId, usage: spec.usage });
    }
    events.push({ type: "turn.completed", threadId: T, turnId });
    agent(sessionId, ...events);
    return turnId;
  };

  const runner = {
    isConnected: () => false,
    runnerId: () => "r1",
    providers: () => providersList,
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: RunnerCommandOf<RunnerCommandName>) => {
      calls.push(command);
      if (command.name === "session.send") {
        const spec = queuedTurns.shift() ?? { files: [{ path: "src/a.ts", additions: 1 }] };
        setImmediate(() => turn(command.sessionId, command.input, spec));
      }
      return {};
    }) as RunnerPort["request"],
  } as unknown as RunnerPort;

  const sessions = new SessionService({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    launcher: { launch: async () => undefined },
    outbox: new Outbox(env.db.db, env.store),
    artifacts: {
      externalizeAttachments: (i: UserInput) => i,
      resolveAttachments: (i: UserInput) => i,
    },
    settings: { get: () => settings } as unknown as SettingsStore,
    tokens: { revokeSession: () => undefined },
  } as unknown as SessionServiceDeps);

  const utility: Pick<UtilityService, "complete"> = {
    complete: async (job, system, prompt) => {
      utilityCalls.push({ job, system, prompt, checksRunning });
      const next = verdicts.length > 1 ? verdicts.shift() : verdicts[0];
      return next ?? verdict(false, "no evidence yet", "Make a change");
    },
  };

  const loop = new GoalLoop({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    project: () => env.githubProject,
    providers: () => providersList,
    settings: () => settings,
    utility,
    send: (id, input) => sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
    hasPendingMessage: (id) => sessions.hasOutbox(id) || sessions.isDelivering(id),
    factoryOverBudget: async () => factoryReason,
    checksRunning: () => checksRunning,
    log: (message) => logs.push(message),
  });
  loop.start();

  const card = (id: string, turnId: string) => {
    const item = env.repo.item(id, `goal-${turnId}`)?.item as ItemOf<"notice"> | undefined;
    return item ? { item, data: GoalVerifyData.parse(item.data) } : undefined;
  };

  const goalEnv: GoalEnv = {
    env,
    sessions,
    loop,
    calls,
    verdicts,
    utilityCalls,
    queuedTurns,
    get providersList() {
      return providersList;
    },
    set providersList(next: ProviderInfo[]) {
      providersList = next;
    },
    get factoryReason() {
      return factoryReason;
    },
    set factoryReason(next: string | null) {
      factoryReason = next;
    },
    get checksRunning() {
      return checksRunning;
    },
    set checksRunning(next: boolean) {
      checksRunning = next;
    },
    logs,
    turnCount: () => turnNo,
    turn,
    closeQuestion: (sessionId) => {
      const open = env.repo
        .rootItems(env.repo.get(sessionId), ["user_question"])
        .find((i) => i.kind === "user_question");
      if (open?.kind !== "user_question") return;
      // The question belongs to the turn that raised it; close it in that turn.
      const record = env.repo.item(sessionId, open.id);
      if (!record) return;
      agent(sessionId, {
        type: "item.completed",
        threadId: record.threadId,
        turnId: record.turnId,
        item: { ...open, status: "completed", answers: { q1: ["This one"] } },
      });
      // The answered turn is over in this scripted env (a real provider resumes it then
      // ends it): settle the session idle so the next message sends as a new turn.
      env.repo.update(sessionId, (s) => (s.status === "waiting" ? { ...s, status: "idle" } : s));
    },
    newSession: (goalReq?: SetSessionGoal) => {
      const goal = goalReq
        ? newSessionGoal(goalReq, new Date(Date.now() - 60_000).toISOString())
        : undefined;
      const s = env.addSession({
        status: "running",
        ...(goal ? { goal } : {}),
        resumeToken: "thread-1",
      });
      agent(s.id, { type: "thread.started", thread: { id: T } });
      return s.id;
    },
    goal: (id) => env.repo.get(id).goal ?? undefined,
    card,
    sends: () => calls.flatMap((c) => (c.name === "session.send" ? [c.input] : [])),
    close: async () => {
      loop.stop();
      await new Promise((resolve) => setImmediate(resolve));
      await env.close();
    },
  };
  return goalEnv;
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait for `check` to hold, up to a generous deadline. */
export async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await wait(5);
  }
}
