import { Settings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import { SessionLifecycle } from "../src/services/sessions/lifecycle";
import type { SessionService } from "../src/services/sessions/session-service";
import type { UtilityService } from "../src/services/utility";
import type { SettingsStore } from "../src/settings-store";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
let lifecycle: SessionLifecycle | undefined;
let logs: string[];

beforeEach(() => {
  env = createGithubEnv();
  logs = [];
});

afterEach(async () => {
  lifecycle?.stop();
  lifecycle = undefined;
  vi.restoreAllMocks();
  await new Promise((resolve) => setImmediate(resolve));
  await env.close();
});

/** What drizzle's sqlite session throws when a read runs after the database closed. */
function closedDatabase(): Error {
  return Object.assign(new Error("Database is closed"), { code: "ERR_INVALID_STATE" });
}

function start(turnSettled: (id: string) => void): void {
  lifecycle = new SessionLifecycle({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    sessions: {
      hasOutbox: () => false,
      flushOutbox: async () => {},
      reconcileQueued: async () => {},
      sweepStalledStarts: () => {},
    } as unknown as SessionService,
    settings: { get: () => Settings.parse({}) } as SettingsStore,
    utility: {} as UtilityService,
    tokens: new McpTokenStore(env.db.db),
    turnSettled,
    log: (message) => logs.push(message),
  });
  lifecycle.start();
}

/** Run the deferred callbacks and report anything that escaped as an uncaught exception. */
async function flush(): Promise<unknown[]> {
  const uncaught: unknown[] = [];
  const capture = (error: unknown) => uncaught.push(error);
  process.on("uncaughtException", capture);
  try {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off("uncaughtException", capture);
  }
  return uncaught;
}

describe("the session lifecycle at shutdown", () => {
  it("catches and logs a settled callback that throws", async () => {
    start(() => {
      throw closedDatabase();
    });
    env.addSession({ status: "idle" });
    expect(await flush()).toEqual([]);
    expect(logs).toHaveLength(1);
  });

  it("runs no settled callback after stop", async () => {
    const settled: string[] = [];
    start((id) => {
      settled.push(id);
      env.repo.find(id);
    });
    env.addSession({ status: "idle" });
    vi.spyOn(env.repo, "find").mockImplementation(() => {
      throw closedDatabase();
    });
    lifecycle?.stop();
    expect(await flush()).toEqual([]);
    expect(settled).toEqual([]);
    expect(logs).toEqual([]);
  });
});
