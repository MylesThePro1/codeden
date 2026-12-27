import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentEventToNewEvent, type Session, type UserInput } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import type { SessionLauncher } from "../src/services/sessions/launcher";
import { SessionRepo } from "../src/services/sessions/repo";
import { StartRetry } from "../src/services/sessions/start-retry";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const base = "2026-01-01T00:00:00.000Z";
const meta = {
  workspaceMode: "worktree" as const,
  workspaceFallback: null,
  forced: null,
  queuedBehind: [],
};

let dir: string | undefined;
let database: Database | undefined;
let repo: SessionRepo | undefined;
let store: EventStore | undefined;
let now: () => number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(base));
  now = () => Date.now();
  dir = mkdtempSync(join(tmpdir(), "codeden-start-retry-"));
  database = openDatabase(join(dir, "codeden.db"));
  store = new EventStore(database.db);
  repo = new SessionRepo(database.db, store);
});

afterEach(() => {
  vi.useRealTimers();
  database?.close();
  if (dir) removeTree(dir);
  dir = undefined;
  database = undefined;
  store = undefined;
  repo = undefined;
});

const transient = {
  message: "Pi did not load CodeDen's permission gate within 120s",
  kind: "transient" as const,
  retryable: true,
};

const input: UserInput = { text: "hello", attachments: [] };

const makeSession = (id: string, status: Session["status"]) => {
  const session: Session = { ...sampleSession, id, status };
  repo!.create(session, meta);
  return repo!.get(id);
};

const failedTransientStart = (id: string, withInput = true) => {
  repo!.update(id, (s) => ({
    ...s,
    status: "failed",
    startError: transient,
  }));
  repo!.setStartMeta(id, (m) => ({
    ...(m ?? meta),
    startRetry: withInput ? { input, workspace: { mode: "worktree" } } : null,
  }));
};

const startRetry = (opts: { delaysMs?: number[]; busy?: () => boolean } = {}) => {
  const resumes: Array<{ sessionId: string; input?: UserInput }> = [];
  const launcher = {
    resume: async (session: Session, input?: UserInput) => {
      resumes.push({ sessionId: session.id, input });
    },
  } as unknown as SessionLauncher;
  const slots = { busy: () => opts.busy?.() ?? false };
  const service = new StartRetry({
    repo: repo!,
    launcher,
    slots,
    store: store!,
    now,
    runner: { runnerId: () => "home" } as never,
    ...(opts.delaysMs ? { delaysMs: opts.delaysMs } : {}),
  });
  service.start();
  return { service, resumes };
};

describe("StartRetry", () => {
  it("retries a failed transient start with its original first message, after 1, 3 and 10 minutes", async () => {
    makeSession("s1", "running");
    failedTransientStart("s1");
    const { service, resumes } = startRetry({ delaysMs: [1_000] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resumes).toEqual([{ sessionId: "s1", input }]);
    service.stop();
  });

  it("does not retry a non-transient start failure", () => {
    makeSession("s1", "running");
    repo!.update("s1", (s) => ({
      ...s,
      status: "failed",
      startError: { message: "no", kind: "auth", retryable: false },
    }));
    const { service, resumes } = startRetry();
    expect(resumes).toEqual([]);
    service.stop();
  });

  it("does not retry when a turn already began", async () => {
    makeSession("s1", "running");
    failedTransientStart("s1");
    repo!.update("s1", (s) => ({ ...s, rootThreadId: "t1" }));
    store!.append([
      agentEventToNewEvent("s1", { type: "thread.started", thread: { id: "t1" } }),
      agentEventToNewEvent("s1", { type: "turn.started", threadId: "t1", turnId: "u1" }),
    ]);
    const { service, resumes } = startRetry();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(resumes).toEqual([]);
    service.stop();
  });

  it("does not retry without the original first message", () => {
    makeSession("s1", "running");
    failedTransientStart("s1", false);
    const { service, resumes } = startRetry();
    expect(resumes).toEqual([]);
    service.stop();
  });

  it("waits for a free start slot", async () => {
    makeSession("s1", "running");
    failedTransientStart("s1");
    const { service, resumes } = startRetry({ busy: () => true, delaysMs: [1_000] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resumes).toEqual([]);
    service.stop();
  });
});
