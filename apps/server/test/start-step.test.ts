import { join } from "node:path";
import type { RunnerCommandName, RunnerCommandOf } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { SessionLauncher } from "../src/services/sessions/launcher";
import { StartSlots } from "../src/services/sessions/start-slots";
import { createGithubEnv, type GithubEnv } from "./support/github-env";
import { waitUntil } from "./support/harness";

type Command = RunnerCommandOf<RunnerCommandName>;

let env: GithubEnv;
let slots: StartSlots;
let launcher: SessionLauncher;

beforeEach(() => {
  env = createGithubEnv();
  slots = new StartSlots(1);
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (_command: Command) => ({ resumeToken: "resume-1" })) as RunnerPort["request"],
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
    startSlots: slots,
  });
});

afterEach(() => env.close());

describe("a start's step", () => {
  it("says it waits for a start slot, then clears once the agent is open", async () => {
    const held = await slots.acquire("r1");
    const session = env.addSession({ status: "idle" });
    const opening = launcher.resume(session);
    await waitUntil(
      () => env.repo.get(session.id).workspace?.starting?.step === "waiting" || undefined,
    );
    held();
    await opening;
    expect(env.repo.get(session.id).workspace?.starting).toBeUndefined();
  });

  it("never queues a project manager behind agent starts", async () => {
    const held = await slots.acquire("r1");
    const session = env.addSession({ status: "idle", role: "pm" });
    await launcher.resume(session);
    expect(slots.waitingFor("r1")).toBe(0);
    held();
  });
});
