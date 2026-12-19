import { agentEventToNewEvent, type Session, Settings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpTokenStore } from "../src/mcp/tokens";
import { SessionLifecycle, type SessionPresence } from "../src/services/sessions/lifecycle";
import type { SessionService } from "../src/services/sessions/session-service";
import type { UtilityService } from "../src/services/utility";
import type { SettingsStore } from "../src/settings-store";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
let lifecycle: SessionLifecycle | undefined;
let calls: { title: number; suggest: number };

beforeEach(() => {
  env = createGithubEnv();
  calls = { title: 0, suggest: 0 };
});

afterEach(async () => {
  lifecycle?.stop();
  // Let the lifecycle's deferred hook finish before the database closes.
  await new Promise((resolve) => setImmediate(resolve));
  lifecycle = undefined;
  await env.close();
});

/** Start a real lifecycle whose utility model just counts its calls. */
function start(presence?: SessionPresence): void {
  const utility = {
    sessionTitle: async () => {
      calls.title++;
      return null;
    },
    suggestFollowups: async () => {
      calls.suggest++;
      return null;
    },
  } as unknown as UtilityService;
  lifecycle = new SessionLifecycle({
    db: env.db.db,
    store: env.store,
    repo: env.repo,
    sessions: {
      isRunning: () => false,
      hasOutbox: () => false,
      flushOutbox: async () => {},
      reconcileQueued: async () => {},
    } as unknown as SessionService,
    settings: { get: () => Settings.parse({}) } as SettingsStore,
    utility,
    tokens: new McpTokenStore(env.db.db),
    ...(presence ? { presence } : {}),
  });
  lifecycle.start();
}

/** Append a completed root turn and let the lifecycle's deferred hook finish. */
async function completedTurn(session: Session): Promise<void> {
  env.store.append([
    agentEventToNewEvent(session.id, {
      type: "turn.completed",
      threadId: session.rootThreadId as string,
      turnId: "turn-1",
    }),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
}

const watched = (viewed: boolean): SessionPresence => ({ isWatched: () => viewed });

describe("utility hooks after a turn", () => {
  it("suggests follow-ups for a watched session", async () => {
    start(watched(true));
    const session = env.addSession({ status: "idle", rootThreadId: "thread-root" });
    await completedTurn(session);
    expect(calls).toEqual({ title: 1, suggest: 1 });
  });

  it("skips suggestions for a session nobody is watching", async () => {
    start(watched(false));
    const session = env.addSession({ status: "idle", rootThreadId: "thread-root" });
    await completedTurn(session);
    expect(calls).toEqual({ title: 1, suggest: 0 });
  });

  it("skips titles and suggestions while another session runs a turn", async () => {
    start(watched(true));
    env.addSession({ status: "running" });
    const session = env.addSession({ status: "idle", rootThreadId: "thread-root" });
    await completedTurn(session);
    expect(calls).toEqual({ title: 0, suggest: 0 });
  });
});
