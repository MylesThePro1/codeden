import { join } from "node:path";
import {
  type RunnerCommandName,
  type RunnerCommandOf,
  Settings,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import { RunnerCommandError } from "../src/runner/client";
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

let env: GithubEnv;
let launcher: SessionLauncher;
let sessions: SessionService;
let lifecycle: SessionLifecycle;
/** The runner refuses new work, as while it drains for a restart. */
let draining: boolean;
/** Provider sessions opened. */
let starts: number;

beforeEach(() => {
  env = createGithubEnv();
  draining = true;
  starts = 0;
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: Command) => {
      if (command.name === "workspace.prepare") {
        if (draining) throw new RunnerCommandError("draining", "Runner is draining");
        return { cwd: env.dir, branch: null, created: true };
      }
      if (command.name === "session.start") {
        if (draining) throw new RunnerCommandError("draining", "Runner is draining");
        starts++;
        return { resumeToken: "resume-1" };
      }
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
  });
  sessions = new SessionService({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    launcher,
    outbox: new Outbox(env.db.db, env.store),
    artifacts: {
      externalizeAttachments: (i: UserInput) => i,
      resolveAttachments: (i: UserInput) => i,
    },
    tokens,
  } as unknown as SessionServiceDeps);
  lifecycle = new SessionLifecycle({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    sessions,
    settings: { get: () => Settings.parse({}) } as SettingsStore,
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

/** Pass the retry time of a waiting session (as the queue's clock would). */
function retryTimePassed(id: string) {
  const session = env.repo.get(id);
  const waiting = session.workspace?.waiting;
  if (!waiting) throw new Error("the session is not waiting");
  env.repo.update(id, (s) => ({
    ...s,
    workspace: {
      ...s.workspace,
      waiting: { ...waiting, retryAt: new Date(Date.now() - 1).toISOString() },
    },
  }));
}

describe("a start while the runner is draining (#27)", () => {
  it("waits in the queue with a reason instead of failing the session", async () => {
    const session = env.addSession({ status: "starting" });
    await launcher.launch(session.id, { workspace: { mode: "worktree" } });

    const queued = env.repo.get(session.id);
    expect(queued.status).toBe("queued");
    expect(queued.workspace?.waiting?.reason).toMatch(/runner is restarting/i);
    expect(Date.parse(queued.workspace?.waiting?.retryAt ?? "")).toBeGreaterThan(Date.now());
    expect(env.repo.find(session.id)?.startMeta?.pending).toMatchObject({ attempts: 1 });
    // Nothing opened, nothing failed, no inbox item.
    expect(starts).toBe(0);
    expect(env.inbox.list({ status: "open" })).toHaveLength(0);
  });

  it("waits for its retry time, then starts the same session once the runner is back", async () => {
    const session = env.addSession({ status: "starting" });
    await launcher.launch(session.id, { workspace: { mode: "worktree" } });
    // Far enough that a slow machine can't reach it before the next line.
    env.repo.update(session.id, (s) => ({
      ...s,
      workspace: {
        ...s.workspace,
        waiting: {
          ...(s.workspace?.waiting ?? { reason: "" }),
          retryAt: new Date(Date.now() + 60_000).toISOString(),
        },
      },
    }));

    // Not before its retry time.
    lifecycle.drainQueue();
    expect(starts).toBe(0);

    draining = false;
    retryTimePassed(session.id);
    lifecycle.drainQueue();
    await sessions.launching.get(session.id);

    expect(env.repo.get(session.id).status).toBe("idle");
    expect(starts).toBe(1);
    // The retry started that session, it never made a second one.
    expect(env.repo.list().filter((s) => s.id === session.id)).toHaveLength(1);
  });

  it("backs off further after a second refusal", async () => {
    const session = env.addSession({ status: "starting" });
    await launcher.launch(session.id, { workspace: { mode: "worktree" } });
    const first = Date.parse(env.repo.get(session.id).workspace?.waiting?.retryAt ?? "");
    expect(first - Date.now()).toBeLessThan(3_000);

    retryTimePassed(session.id);
    lifecycle.drainQueue();
    await sessions.launching.get(session.id);
    const again = env.repo.get(session.id);
    expect(again.status).toBe("queued");
    expect(env.repo.find(session.id)?.startMeta?.pending?.attempts).toBe(2);
    expect(Date.parse(again.workspace?.waiting?.retryAt ?? "") - Date.now()).toBeGreaterThan(3_500);
  });
});
