import { join } from "node:path";
import {
  type ProviderInfo,
  type RunnerCommandName,
  type RunnerCommandOf,
  Settings,
  StartSessionRequest,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { SessionLauncher } from "../src/services/sessions/launcher";
import { SessionLifecycle } from "../src/services/sessions/lifecycle";
import { Outbox } from "../src/services/sessions/outbox";
import { SessionService, type SessionServiceDeps } from "../src/services/sessions/session-service";
import type { UtilityService } from "../src/services/utility";
import type { SettingsStore } from "../src/settings-store";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

type Command = RunnerCommandOf<RunnerCommandName>;

/** Slots of the machine-wide limit in these tests. */
const CAP = 2;

let env: GithubEnv;
let launcher: SessionLauncher;
let sessions: SessionService;
let lifecycle: SessionLifecycle;

beforeEach(() => {
  env = createGithubEnv();
  const settings = {
    get: () => Settings.parse({ limits: { maxActiveSessions: CAP } }),
  } as SettingsStore;
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () =>
      [
        { id: "fake", displayName: "Fake", models: [], capabilities: { readOnly: true } },
      ] as unknown as ProviderInfo[],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: Command) => {
      if (command.name === "workspace.prepare")
        return { cwd: env.dir, branch: null, created: true };
      if (command.name === "session.start") return { resumeToken: "resume-1" };
      return {};
    }) as RunnerPort["request"],
  } as unknown as RunnerPort;
  const tokens = new McpTokenStore(env.db.db);
  launcher = new SessionLauncher({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    home: env.dir,
    worktreesDir: join(env.dir, "wt"),
    orchestratorDir: join(env.dir, "orchestrator"),
    tokens,
    limit: () => settings.get().limits.maxActiveSessions,
  });
  sessions = new SessionService({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    settings,
    launcher,
    outbox: new Outbox(env.db.db, env.store),
    artifacts: {
      externalizeAttachments: (i: UserInput) => i,
      resolveAttachments: (i: UserInput) => i,
    },
    tokens,
    // The shared turn limit is another line (none here): admit everything in this test.
    turnLimit: {
      admit: () => true,
      release: () => undefined,
    } as unknown as SessionServiceDeps["turnLimit"],
  } as unknown as SessionServiceDeps);
  lifecycle = new SessionLifecycle({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    sessions,
    settings,
    utility: {} as UtilityService,
    tokens,
  });
  lifecycle.start();
});

afterEach(async () => {
  lifecycle.stop();
  // Let the lifecycle's deferred queue drain run before the database closes.
  await new Promise((resolve) => setImmediate(resolve));
  await env.close();
});

/** A start of the given role in the test project, as the PM or the user would make it. */
function start(text: string, role: "agent" | "pm" = "agent") {
  return sessions.start(
    StartSessionRequest.parse({
      role,
      projectId: env.githubProject.id,
      input: { text, attachments: [] },
      workspace: { mode: "worktree" },
    }),
  );
}

async function running(id: string): Promise<void> {
  await vi.waitFor(() => expect(env.repo.get(id).status).toBe("running"));
}

describe("the machine-wide agent limit (#603)", () => {
  it("queues a session beyond the cap and starts the oldest when a slot frees", async () => {
    const first = await start("first task");
    const second = await start("second task");
    expect(first.status).toBe("started");
    expect(second.status).toBe("started");
    if (first.status !== "started" || second.status !== "started") return;
    await running(first.sessionId);
    await running(second.sessionId);

    // At the cap: a third agent waits in the queue, with the reason on it.
    const third = await start("third task");
    expect(third.status).toBe("queued");
    if (third.status !== "queued") return;
    expect(third.behind).toEqual([]);
    expect(env.repo.get(third.sessionId).status).toBe("queued");
    expect(env.repo.get(third.sessionId).workspace?.waiting?.reason).toMatch(
      /waiting for a free agent slot/i,
    );

    // A PM is exempt: the control layer starts even at the cap.
    const pm = await start("plan the work", "pm");
    expect(pm.status).toBe("started");
    if (pm.status !== "started") return;
    // It is a role session, so it holds no slot and the third stays queued.
    await running(pm.sessionId);
    expect(env.repo.get(third.sessionId).status).toBe("queued");

    // One agent between turns frees its slot: the oldest queued session starts.
    env.repo.update(first.sessionId, (s) => ({ ...s, status: "idle" }));
    await running(third.sessionId);
    expect(env.repo.get(third.sessionId).workspace?.waiting).toBeUndefined();
  });
});
