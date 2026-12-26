import { join } from "node:path";
import {
  type AgentEvent,
  agentEventToNewEvent,
  type ProviderInfo,
  type RateLimitWindow,
  type RunnerCommandName,
  type RunnerCommandOf,
  type TurnKind,
  type UserInput,
  withTurnedOff,
} from "@codeden/contracts";
import { McpTokenStore } from "../../src/mcp/tokens";
import { type MemoryOneShotCall, MemoryService } from "../../src/services/memory/memory-service";
import type { ProjectService } from "../../src/services/projects/project-service";
import { ProjectService as ProjectServiceImpl } from "../../src/services/projects/project-service";
import type { RunnerPort } from "../../src/services/runner-port";
import { SessionLauncher } from "../../src/services/sessions/launcher";
import { Outbox } from "../../src/services/sessions/outbox";
import {
  SessionService,
  type SessionServiceDeps,
} from "../../src/services/sessions/session-service";
import { SettingsStore } from "../../src/settings-store";
import { createGithubEnv, type GithubEnv } from "./github-env";

export type Command = RunnerCommandOf<RunnerCommandName>;

/** What the scripted utility (one-shot) model was asked, in order. */
export interface OneShotCall extends MemoryOneShotCall {
  providerId: string;
}

const T = "t-root";

/** A provider the runner lists: models with the data-use labels a test gives them. */
export function fakeProviderInfo(
  id: string,
  models: ProviderInfo["models"],
  extra: Partial<ProviderInfo> = {},
): ProviderInfo {
  return {
    id,
    displayName: id,
    models,
    capabilities: {
      resume: true,
      steer: true,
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
      systemPrompt: true,
    },
    ...extra,
  };
}

const unknownPolicy = {
  training: "unknown",
  retention: "unknown",
  source: null,
  checkedAt: null,
} as const;

/** The default Fake provider: `fake-1` (default) and `fake-2`, both policy unknown (#10). */
export const fakeInfo = (): ProviderInfo =>
  fakeProviderInfo("fake", [
    {
      id: "fake-1",
      label: "Fake 1",
      efforts: [],
      isDefault: true,
      free: true,
      dataPolicy: unknownPolicy,
    },
    { id: "fake-2", label: "Fake 2", efforts: [], free: true, dataPolicy: unknownPolicy },
  ]);

/**
 * Compaction memory flush (#84) over a real database and `SessionService`, with a scripted
 * runner: `session.send` and `session.compact` run a scripted turn like the checks env, and
 * the utility model is the scripted one-shot port the memory service is wired with (the same
 * seam `ProviderUtilityService`'s tests script). Nothing here spawns a process or a model.
 */
export interface MemoryEnv {
  env: GithubEnv;
  repo: GithubEnv["repo"];
  settings: SettingsStore;
  projects: ProjectService;
  sessions: SessionService;
  memory: MemoryService;
  launcher: SessionLauncher;
  /** Providers the scripted runner lists (tests replace the list). */
  providers: ProviderInfo[];
  /** Rate-limit windows the flush's limit-aware deferral reads (tests replace the list). */
  rateLimits: RateLimitWindow[];
  /** Memory-service log lines, in order (the #81 opt-in audit lands here). */
  logs: string[];
  /** Every utility one-shot the memory service asked for, in order. */
  oneShotCalls: OneShotCall[];
  /** What the utility model answers next (tests replace it; throwing fails the flush). */
  oneShotReply: (call: OneShotCall) => string;
  /** Runner commands received, in order. */
  calls: Command[];
  /** A session in the env's project, with its root thread started. */
  newSession: (patch?: Parameters<GithubEnv["addSession"]>[0]) => string;
  /** One scripted turn: a user message and the agent's reply, completed. */
  runTurn: (sessionId: string, userText: string, replyText: string) => string;
  /** Turn on the utility model settings: provider and model the flush resolves first. */
  setUtilityModel: (provider: string, model: string | null) => void;
  /** Turn the pre-compaction flush on (with cap overrides). */
  enableFlush: (patch?: { maxEntriesPerFlush?: number; maxEntryChars?: number }) => void;
  /** The project's may-train block, flipped the way Settings writes it (a project event). */
  setBlockTrainingModels: (block: boolean) => void;
  close: () => Promise<void>;
}

export function createMemoryEnv(): MemoryEnv {
  const env = createGithubEnv();
  const projects = new ProjectServiceImpl({
    db: env.db.db,
    store: env.store,
    exec: async () => ({
      code: 0,
      stdout: "",
      stderr: "",
      notFound: false,
      timedOut: false,
      path: null,
    }),
    projectsDir: env.dir,
  });
  const settings = new SettingsStore(join(env.dir, "settings.json"));
  const calls: Command[] = [];
  const oneShotCalls: OneShotCall[] = [];
  let turnNo = 0;

  const out: MemoryEnv = {
    env,
    repo: env.repo,
    settings,
    projects,
    sessions: undefined as unknown as SessionService,
    memory: undefined as unknown as MemoryService,
    launcher: undefined as unknown as SessionLauncher,
    providers: [fakeInfo()],
    rateLimits: [],
    logs: [],
    oneShotCalls,
    oneShotReply: () => "",
    calls,
    newSession: (patch) => {
      const s = env.addSession({
        status: "idle",
        provider: "fake",
        model: "fake-1",
        resumeToken: "thread-1",
        ...patch,
      });
      env.store.append([agentEventToNewEvent(s.id, { type: "thread.started", thread: { id: T } })]);
      return s.id;
    },
    runTurn: (sessionId, userText, replyText) => {
      const turnId = `u${++turnNo}`;
      const events: AgentEvent[] = [
        { type: "turn.started", threadId: T, turnId },
        {
          type: "item.completed",
          threadId: T,
          turnId,
          item: {
            id: `msg-${turnId}`,
            kind: "user_message",
            status: "completed",
            input: { text: userText, attachments: [] } satisfies UserInput,
          },
        },
        {
          type: "item.completed",
          threadId: T,
          turnId,
          item: {
            id: `reply-${turnId}`,
            kind: "assistant_message",
            status: "completed",
            text: replyText,
          },
        },
        { type: "turn.completed", threadId: T, turnId },
      ];
      env.store.append(events.map((e) => agentEventToNewEvent(sessionId, e)));
      return turnId;
    },
    setUtilityModel: (provider, model) => {
      settings.update({ utilityModel: { provider, model } });
    },
    enableFlush: (patch) => {
      settings.update({ memoryFlush: { enabled: true, ...patch } });
    },
    setBlockTrainingModels: (block) => {
      const project = projects.get(env.githubProject.id);
      env.store.append([
        {
          type: "project.updated",
          sessionId: null,
          payload: { project: { ...project, blockTrainingModels: block } },
        },
      ]);
    },
    close: async () => {
      await env.close();
    },
  };

  const scriptedTurn = (sessionId: string, input: UserInput | null, kind?: TurnKind) => {
    const turnId = `u${++turnNo}`;
    const events: AgentEvent[] = [
      { type: "turn.started", threadId: T, turnId, ...(kind ? { kind } : {}) },
      ...(input
        ? [
            {
              type: "item.completed" as const,
              threadId: T,
              turnId,
              item: {
                id: `msg-${turnId}`,
                kind: "user_message" as const,
                status: "completed" as const,
                input,
              },
            },
          ]
        : []),
      { type: "turn.completed", threadId: T, turnId },
    ];
    setImmediate(() => env.store.append(events.map((e) => agentEventToNewEvent(sessionId, e))));
  };

  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => withTurnedOff(out.providers, settings.get().providers),
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: Command) => {
      calls.push(command);
      if (command.name === "session.send") {
        const input = command.input;
        setImmediate(() => scriptedTurn(command.sessionId, input));
      }
      if (command.name === "session.compact") {
        setImmediate(() => scriptedTurn(command.sessionId, null, "compact"));
      }
      return {};
    }) as RunnerPort["request"],
  } as unknown as RunnerPort;

  const memory = new MemoryService({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    projects,
    settings: () => settings.get(),
    providers: () => withTurnedOff(out.providers, settings.get().providers),
    inbox: env.inbox,
    oneShot: {
      oneShot: async (providerId, req) => {
        const call: OneShotCall = { providerId, ...req };
        oneShotCalls.push(call);
        const text = out.oneShotReply(call);
        return { text, modelId: req.model ?? null };
      },
      available: () => out.providers.map((p) => p.id),
    },
    rateLimitWindows: () => out.rateLimits,
    log: (message: string) => out.logs.push(message),
  });
  out.memory = memory;

  const launcher = new SessionLauncher({
    repo: env.repo,
    projects,
    runner,
    tokens: new McpTokenStore(env.db.db),
    home: env.dir,
    worktreesDir: join(env.dir, "wt"),
    orchestratorDir: join(env.dir, "orchestrator"),
    projectMemory: (projectId: string) => memory.memoryNote(projectId),
  } as never);
  out.launcher = launcher;

  out.sessions = new SessionService({
    repo: env.repo,
    projects,
    runner,
    inbox: env.inbox,
    launcher: { launch: async () => undefined, resume: async () => undefined } as never,
    outbox: new Outbox(env.db.db, env.store),
    artifacts: env.artifacts,
    settings,
    tokens: { revokeSession: () => undefined },
    memory,
  } as unknown as SessionServiceDeps);

  return out;
}

/** Poll `check` until it holds (a generous deadline, like the flaws suites). */
export async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
