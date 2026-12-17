import { join } from "node:path";
import type { RunnerCommandName, RunnerCommandOf, SessionOptions } from "@codeden/contracts";
import { defaultSettings } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import type { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { SessionLauncher } from "../src/services/sessions/launcher";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

type Command = RunnerCommandOf<RunnerCommandName>;

/**
 * Idle suspension settings reach the runner per session (#99): the launcher sends
 * `idleSuspendMs` from Settings — the minutes for an agent session, 0 for an exempt role —
 * so the runner's sweep and the provider's own idle timer agree, and 0 disables both.
 */

let env: GithubEnv;
afterEach(() => env?.close());

function launcherWith(
  idleSuspend: { minutes: number; exemptRoles: string[] } | undefined,
  captured: SessionOptions[],
) {
  env = createGithubEnv();
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: Command) => {
      if (command.name === "session.start") captured.push(command.options);
      return { resumeToken: "resume-1" };
    }) as RunnerPort["request"],
  } as unknown as RunnerPort;
  return new SessionLauncher({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    home: env.dir,
    worktreesDir: join(env.dir, "wt"),
    orchestratorDir: join(env.dir, "orchestrator"),
    tokens: new McpTokenStore(env.db.db),
    ...(idleSuspend ? { idleSuspend: () => idleSuspend } : {}),
  });
}

describe("idle suspension per-session threshold (#99)", () => {
  it("defaults: 15 minutes of idle for agents, never for orchestrator/PM (settings defaults)", () => {
    const sessions = defaultSettings().sessions;
    expect(sessions.providerIdleSuspendMinutes).toBe(15);
    expect(sessions.providerIdleSuspendExemptRoles).toEqual(["orchestrator", "pm"]);
    expect(sessions.providerIdleSuspendMemoryReserveMiB).toBe(4096);
  });

  it("sends the minutes as idleSuspendMs for an agent session", async () => {
    const captured: SessionOptions[] = [];
    const launcher = launcherWith({ minutes: 20, exemptRoles: ["orchestrator", "pm"] }, captured);
    const session = env.addSession({ status: "idle", role: "agent" });
    await launcher.resume(session);
    expect(captured[0]?.idleSuspendMs).toBe(20 * 60_000);
  });

  it("sends 0 for an exempt role, and honours a changed exemption list", async () => {
    const captured: SessionOptions[] = [];
    const launcher = launcherWith({ minutes: 20, exemptRoles: ["agent"] }, captured);
    const agent = env.addSession({ status: "idle", role: "agent" });
    const pm = env.addSession({ status: "idle", role: "pm" });
    await launcher.resume(agent);
    await launcher.resume(pm);
    expect(captured[0]?.idleSuspendMs).toBe(0);
    expect(captured[1]?.idleSuspendMs).toBe(20 * 60_000);
  });

  it("0 minutes disables suspension for every role", async () => {
    const captured: SessionOptions[] = [];
    const launcher = launcherWith({ minutes: 0, exemptRoles: [] }, captured);
    const session = env.addSession({ status: "idle", role: "agent" });
    await launcher.resume(session);
    expect(captured[0]?.idleSuspendMs).toBe(0);
  });
});
