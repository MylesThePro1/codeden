import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentEventToNewEvent, type ProviderInfo } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import type { RunnerPort } from "../src/services/runner-port";
import {
  LOST_TURN_CONTINUE_MESSAGE,
  LOST_TURN_GRACE_MS,
  SessionRecovery,
} from "../src/services/sessions/recovery";
import { SessionRepo } from "../src/services/sessions/repo";
import type { SessionService } from "../src/services/sessions/session-service";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

/**
 * A turn end that never reached the server leaves a session `running` with nothing behind it.
 * The sweep settles it like a reconnect would: close the orphaned turn and continue the work,
 * but never touch a turn the runner still runs.
 */
let dir: string;
let database: Database;
let store: EventStore;
let repo: SessionRepo;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-lost-turn-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  repo = new SessionRepo(database.db, store);
  store.append([
    {
      type: "session.created",
      sessionId: "s1",
      payload: { session: { ...sampleSession, resumeToken: "r-1" } },
    },
  ]);
  store.append([
    agentEventToNewEvent("s1", { type: "thread.started", thread: { id: "t1" } }),
    agentEventToNewEvent("s1", { type: "turn.started", threadId: "t1", turnId: "u1" }),
  ]);
});

afterEach(async () => {
  database.close();
  await removeTree(dir);
});

function recovery(runnerState: "idle" | "running" | "suspended") {
  const continued = vi.fn(async () => {});
  const flushed = vi.fn(async () => {});
  const runner = {
    providers: () => [{ id: "fake", capabilities: { resume: true } }] as unknown as ProviderInfo[],
    request: async (command: { name: string }) => {
      if (command.name !== "runner.status") throw new Error(`unexpected ${command.name}`);
      return {
        sessions: [{ sessionId: "s1", providerId: "fake", state: runnerState, resumeToken: "r-1" }],
        ptys: [],
        journal: { lastSeq: 0, unacked: 0 },
        draining: false,
      };
    },
  } as unknown as RunnerPort;
  const sessions = {
    launching: new Map<string, Promise<void>>(),
    isDelivering: () => false,
    hasOutbox: () => false,
    continueAfterRestart: continued,
    flushOutbox: flushed,
    releaseOutboxes: () => {},
  } as unknown as SessionService;
  const service = new SessionRecovery({
    repo,
    sessions,
    launcher: { fail: vi.fn() } as never,
    runner,
  });
  return { service, continued, flushed };
}

describe("lost turn ends", () => {
  it("continues a session whose turn the runner no longer runs", async () => {
    const { service, continued, flushed } = recovery("idle");
    await service.sweep(Date.now() + LOST_TURN_GRACE_MS);
    expect(continued).toHaveBeenCalledTimes(1);
    expect(continued).toHaveBeenCalledWith("s1", LOST_TURN_CONTINUE_MESSAGE);
    expect(repo.turn("s1", "u1")?.status).toBe("interrupted");
    expect(flushed).toHaveBeenCalledWith("s1");
  });

  it("leaves a turn the runner still runs alone", async () => {
    const { service, continued } = recovery("running");
    await service.sweep(Date.now() + LOST_TURN_GRACE_MS);
    expect(continued).not.toHaveBeenCalled();
    expect(repo.turn("s1", "u1")?.status).toBe("running");
  });

  it("waits the grace period before deciding a session is lost", async () => {
    const { service, continued } = recovery("idle");
    await service.sweep(Date.now());
    expect(continued).not.toHaveBeenCalled();
    expect(repo.turn("s1", "u1")?.status).toBe("running");
  });
});
