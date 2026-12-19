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

/**
 * The single start limiter and its budgets, end to end (#114 follow-up): the launcher's
 * per-runner slots bound concurrent boots; a start stopped while it waits for a slot never
 * opens; a start the runner does not answer fails with the step, elapsed and retry named.
 */

type Command = RunnerCommandOf<RunnerCommandName>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let env: GithubEnv;
let slots: StartSlots;
let calls: string[];
let launcher: SessionLauncher;
let logs: string[];

/** A runner that answers `session.start` after `delayMs`, honouring the timeout it is given. */
function fakeRunner(delayMs: number, capMs = 800) {
  let inFlight = 0;
  const flight = { max: 0 };
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: Command, timeoutMs?: number) => {
      calls.push(command.name);
      if (command.name !== "session.start") return { resumeToken: "t", cwd: env.dir };
      inFlight++;
      flight.max = Math.max(flight.max, inFlight);
      try {
        const wait = Math.min(timeoutMs ?? Number.POSITIVE_INFINITY, capMs);
        await sleep(wait);
        if ((timeoutMs ?? Number.POSITIVE_INFINITY) < delayMs)
          throw Object.assign(new Error("Runner command session.start timed out"), {
            code: "timeout",
            name: "RunnerCommandError",
          });
        return { resumeToken: "resume-1" };
      } finally {
        inFlight--;
      }
    }) as RunnerPort["request"],
  } as unknown as RunnerPort;
  return { runner, flight };
}

function makeLauncher(
  runner: RunnerPort,
  extra: { startTimeoutMs?: number } = {},
): SessionLauncher {
  return new SessionLauncher({
    repo: env.repo,
    projects: { get: () => env.githubProject } as unknown as ProjectService,
    runner,
    inbox: env.inbox,
    home: env.dir,
    worktreesDir: join(env.dir, "wt"),
    orchestratorDir: join(env.dir, "orchestrator"),
    tokens: new McpTokenStore(env.db.db),
    startSlots: slots,
    log: (m) => logs.push(m),
    ...extra,
  });
}

beforeEach(() => {
  env = createGithubEnv();
  slots = new StartSlots(1);
  calls = [];
  logs = [];
  launcher = makeLauncher(fakeRunner(0).runner);
});
afterEach(() => env.close());

describe("starts under load (#114)", () => {
  it("bounds concurrent boots through the one per-runner limiter", async () => {
    slots = new StartSlots(2);
    const { runner, flight } = fakeRunner(80);
    launcher = makeLauncher(runner);
    const sessions = Array.from({ length: 6 }, () => env.addSession({ status: "idle" }));
    await Promise.all(sessions.map((s) => launcher.resume(s)));
    expect(flight.max).toBeLessThanOrEqual(2);
    expect(calls.filter((c) => c === "session.start")).toHaveLength(6);
  });

  it("never opens a start stopped while it waited for a slot", async () => {
    const held = await slots.acquire("r1");
    const session = env.addSession({ status: "idle" });
    const opening = launcher.resume(session);
    await waitUntil(
      () => env.repo.get(session.id).workspace?.starting?.step === "waiting" || undefined,
    );
    env.repo.update(session.id, (s) => ({ ...s, status: "stopped" }));
    held();
    await opening;
    expect(calls.filter((c) => c === "session.start")).toHaveLength(0);
    expect(
      env.inbox.list({ sessionId: session.id }).filter((i) => i.kind === "run_failed"),
    ).toHaveLength(0);
  });

  it("names the step, elapsed, budget and retry when the runner does not answer in time", async () => {
    launcher = makeLauncher(fakeRunner(5_000).runner, { startTimeoutMs: 150 });
    const session = env.addSession({ status: "starting" });
    const error = await launcher.resume(session).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toContain("step=opening");
    expect(error?.message).toContain("elapsed=");
    expect(error?.message).toContain("budget=");
    expect(error?.message).toMatch(/retry/i);
    // The slot is free again: the budget was spent, not leaked.
    expect(slots.busy("r1")).toBe(false);
  });
});
