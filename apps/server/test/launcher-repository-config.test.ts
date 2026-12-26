import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderInfo, RunnerCommandName, RunnerCommandOf } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { SessionLauncher } from "../src/services/sessions/launcher";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

type Command = RunnerCommandOf<RunnerCommandName>;

let env: GithubEnv;
let launcher: SessionLauncher;
let allowed: boolean;

beforeEach(() => {
  allowed = false;
  env = createGithubEnv();
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [] as ProviderInfo[],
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
    repositoryAgentConfig: () => allowed,
  });
});

afterEach(() => env.close());

describe("repository agent config sent to a session", () => {
  it("carries the person's allowance, and only when given", () => {
    const session = env.addSession({ provider: "fake", autonomy: "auto" });
    expect(launcher.sessionOptions(session).allowRepositoryAgentConfig).toBeUndefined();
    allowed = true;
    expect(launcher.sessionOptions(session).allowRepositoryAgentConfig).toBe(true);
  });
});

describe("tool rules sent to a session", () => {
  const rule = { event: "pre_tool", command: "guard", required: true };
  const write = (text: string) => {
    mkdirSync(join(env.githubProject.path, ".codeden"), { recursive: true });
    writeFileSync(join(env.githubProject.path, ".codeden", "project.json"), text);
  };

  it("sends valid rules and refuses to start when they can't be read", () => {
    const session = env.addSession({ provider: "fake", autonomy: "auto" });
    write(JSON.stringify({ hooks: [rule] }));
    expect(launcher.sessionOptions(session).preToolHooks).toEqual([rule]);
    for (const broken of [
      `{ "hooks": [${JSON.stringify(rule)}], }`,
      JSON.stringify({ hooks: [rule], checks: 5 }),
      JSON.stringify({ hooks: [{ ...rule, event: "pre-tool" }] }),
    ]) {
      write(broken);
      expect(() => launcher.sessionOptions(session)).toThrow(/tool rules can't be read/);
    }
    // A mistake in a file without rules keeps today's behaviour.
    write(JSON.stringify({ checks: 5 }));
    expect(launcher.sessionOptions(session).preToolHooks).toBeUndefined();
  });
});
