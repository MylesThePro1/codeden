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

/** One of the stub provider's models, by id; the rest of the shape is unused here. */
const model = (id: string, training: "may-train" | "no-train") =>
  ({
    id,
    label: id,
    dataPolicy: { training, retention: "unknown", source: null, checkedAt: null },
  }) as unknown as ProviderInfo["models"][number];

beforeEach(() => {
  env = createGithubEnv();
  const providers = [
    {
      id: "fake",
      models: [model("safe", "no-train"), model("trainy", "may-train")],
    },
  ] as unknown as ProviderInfo[];
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => providers,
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
  });
});

afterEach(() => env.close());

describe("session options sent to a session (#94)", () => {
  it("marks the session when its model is known to may train, and only then (#10)", () => {
    const trainy = env.addSession({ provider: "fake", model: "trainy", autonomy: "full" });
    expect(launcher.sessionOptions(trainy).modelMayTrain).toBe(true);
    const safe = env.addSession({ provider: "fake", model: "safe", autonomy: "full" });
    expect(launcher.sessionOptions(safe).modelMayTrain).toBeUndefined();
    const unknown = env.addSession({ provider: "fake", model: "mystery", autonomy: "full" });
    expect(launcher.sessionOptions(unknown).modelMayTrain).toBeUndefined();
  });
});
