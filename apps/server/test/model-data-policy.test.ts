import {
  defaultSettings,
  type Project,
  type ProviderInfo,
  type RunnerCommandName,
  type RunnerCommandOf,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pickTarget } from "../src/services/orchestration/role-fallback";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { Outbox } from "../src/services/sessions/outbox";
import { SessionService, type SessionServiceDeps } from "../src/services/sessions/session-service";
import type { SettingsStore } from "../src/settings-store";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

const MAY_TRAIN = "free-model";
const SAFE = "safe-model";

const provider: ProviderInfo = {
  id: "fake",
  displayName: "Fake",
  models: [
    {
      id: MAY_TRAIN,
      label: "Free model",
      efforts: [],
      free: true,
      dataPolicy: {
        training: "may-train",
        retention: "kept",
        source: null,
        checkedAt: null,
      },
    },
    {
      id: SAFE,
      label: "Safe model",
      efforts: [],
      isDefault: true,
      free: true,
      dataPolicy: {
        training: "no-train",
        retention: "unknown",
        source: null,
        checkedAt: null,
      },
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
};

let env: GithubEnv;
let sessions: SessionService;
let logs: string[];
let project: Project;

const startOn = (model: string) =>
  sessions.start({
    projectId: project.id,
    role: "agent",
    provider: "fake",
    model,
    workspace: { mode: "worktree" },
    startedBy: { kind: "user" },
  });

beforeEach(() => {
  env = createGithubEnv();
  logs = [];
  project = env.githubProject;
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [provider],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (
      _command: RunnerCommandOf<RunnerCommandName>,
    ) => ({})) as RunnerPort["request"],
  } as unknown as RunnerPort;
  sessions = new SessionService({
    repo: env.repo,
    projects: { get: () => project } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    launcher: { launch: async () => undefined },
    outbox: new Outbox(env.db.db, env.store),
    artifacts: {
      externalizeAttachments: (i: UserInput) => i,
      resolveAttachments: (i: UserInput) => i,
    },
    settings: { get: () => defaultSettings() } as unknown as SettingsStore,
    tokens: { revokeSession: () => undefined },
    log: (message: string) => logs.push(message),
  } as unknown as SessionServiceDeps);
});

afterEach(async () => {
  await Promise.allSettled(sessions.launching.values()).catch(() => undefined);
  await new Promise((resolve) => setImmediate(resolve));
  await env.close();
});

// #81: "Allow open/free models on private projects" is OFF by default (the #10 fail-closed
// block); turning it on maps to `blockTrainingModels: false` for that project.
describe("may-train models on a private project (#81)", () => {
  it("refuses to start on a may-train model while the toggle is off", async () => {
    project = { ...env.githubProject, blockTrainingModels: true };
    await expect(startOn(MAY_TRAIN)).rejects.toMatchObject({ code: "model_may_train" });
    expect(env.repo.activeWork(project.id)).toEqual([]);
    expect(logs).toEqual([]);
  });

  it("treats an unset toggle as off (fail closed)", async () => {
    project = {
      ...env.githubProject,
      blockTrainingModels: undefined,
    } as unknown as Project;
    await expect(startOn(MAY_TRAIN)).rejects.toMatchObject({ code: "model_may_train" });
  });

  it("starts on a may-train model when the toggle is on, recording and logging it", async () => {
    project = { ...env.githubProject, blockTrainingModels: false };
    const started = await startOn(MAY_TRAIN);
    if (started.status !== "started") throw new Error(started.status);
    const detail = sessions.detail(started.sessionId);
    expect(detail.startMeta?.modelTraining).toBe("may-train");
    expect(detail.startMeta?.mayTrainAllowed).toMatchObject({
      projectId: project.id,
      projectName: project.name,
      provider: "fake",
      model: MAY_TRAIN,
    });
    expect(detail.startMeta?.mayTrainAllowed?.at).toBeTruthy();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(project.name);
    expect(logs[0]).toContain("fake");
    expect(logs[0]).toContain(MAY_TRAIN);
  });

  it("records and logs a switch onto a may-train model when the toggle is on", async () => {
    project = { ...env.githubProject, blockTrainingModels: false };
    const started = await startOn(SAFE);
    if (started.status !== "started") throw new Error(started.status);
    expect(logs).toEqual([]);
    expect(sessions.detail(started.sessionId).startMeta?.mayTrainAllowed).toBeUndefined();

    await sessions.update(started.sessionId, { model: MAY_TRAIN });
    expect(sessions.detail(started.sessionId).startMeta?.mayTrainAllowed).toMatchObject({
      projectId: project.id,
      provider: "fake",
      model: MAY_TRAIN,
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(MAY_TRAIN);
  });

  it("refuses a switch onto a may-train model while the toggle is off", async () => {
    project = { ...env.githubProject, blockTrainingModels: true };
    const started = await startOn(SAFE);
    if (started.status !== "started") throw new Error(started.status);
    await expect(sessions.update(started.sessionId, { model: MAY_TRAIN })).rejects.toMatchObject({
      code: "model_may_train",
    });
    expect(sessions.detail(started.sessionId).session.model).toBe(SAFE);
    expect(logs).toEqual([]);
  });

  it("never promotes onto a may-train model while off, and may when on (#80 gate)", () => {
    const base = {
      preferred: [{ provider: "fake", model: MAY_TRAIN, effort: null }],
      providers: [provider],
      ready: null,
      limited: {},
      now: 0,
    };
    expect(pickTarget({ ...base, blockTrainingModels: true })?.model).not.toBe(MAY_TRAIN);
    expect(pickTarget({ ...base, blockTrainingModels: false })?.model).toBe(MAY_TRAIN);
  });
});
