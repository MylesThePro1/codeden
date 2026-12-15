import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import { retryRunFailed } from "../src/services/inbox-retry";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { SessionLauncher } from "../src/services/sessions/launcher";
import { StartGate } from "../src/services/sessions/start-gate";
import { START_STUCK_MS, setStartStep, stuckStart } from "../src/services/sessions/start-progress";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
let launcher: SessionLauncher;

beforeEach(() => {
  env = createGithubEnv();
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: async () => ({}),
  } as unknown as RunnerPort;
  launcher = new SessionLauncher({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    home: env.dir,
    worktreesDir: join(env.dir, "wt"),
    orchestratorDir: join(env.dir, "orchestrator"),
    tokens: new McpTokenStore(env.db.db),
    startGate: new StartGate(2),
  });
});

afterEach(() => env.close());

const oldStep = () => ({
  step: "agent" as const,
  detail: "opencode",
  since: new Date(Date.now() - START_STUCK_MS - 60_000).toISOString(),
});

describe("start steps", () => {
  it("records a step only while the session is starting", () => {
    const session = env.addSession({ status: "starting" });
    setStartStep(env.repo, session.id, "workspace", "widgets");
    expect(env.repo.get(session.id).workspace?.startStep).toMatchObject({
      step: "workspace",
      detail: "widgets",
    });
    env.repo.update(session.id, (s) => ({ ...s, status: "idle" }));
    setStartStep(env.repo, session.id, "agent");
    expect(env.repo.get(session.id).workspace?.startStep?.step).toBe("workspace");
  });

  it("keeps the first time of a step that hasn't changed", () => {
    const session = env.addSession({ status: "starting" });
    setStartStep(env.repo, session.id, "workspace");
    const first = env.repo.get(session.id).workspace?.startStep?.since;
    setStartStep(env.repo, session.id, "workspace");
    expect(env.repo.get(session.id).workspace?.startStep?.since).toBe(first);
  });
});

describe("a stuck start", () => {
  it("is not stuck before 10 minutes", () => {
    const session = env.addSession({
      status: "starting",
      workspace: { startStep: { ...oldStep(), since: new Date().toISOString() } },
    });
    expect(stuckStart(env.repo.get(session.id))).toBeNull();
  });

  it("explains itself, offers Retry and Retry continues the same session", async () => {
    const session = env.addSession({ status: "starting", workspace: { startStep: oldStep() } });
    launcher.checkStuckStarts();

    const failed = env.repo.get(session.id);
    expect(failed.status).toBe("failed");
    expect(failed.workspace?.startStep).toBeUndefined();
    expect(failed.workspace?.waiting?.reason).toMatch(/no progress for 10 minutes/);
    expect(failed.workspace?.waiting?.reason).toMatch(/never a new one/);

    const [item] = env.inbox.list({ sessionId: session.id });
    expect(item?.kind).toBe("run_failed");
    expect(item?.body).toMatch(/no progress for 10 minutes/);

    const sent: string[] = [];
    await retryRunFailed(
      {
        inbox: env.inbox,
        repo: env.repo,
        sessions: {
          send: async (id) => {
            sent.push(id);
            return { status: "queued" };
          },
        },
        runnable: () => ({
          runnable: true,
          reason: null,
          until: null,
          detail: null,
          fix: null,
          message: null,
        }),
      },
      item?.id as string,
    );
    expect(sent).toEqual([session.id]);
    expect(env.repo.list()).toHaveLength(1);
  });
});
