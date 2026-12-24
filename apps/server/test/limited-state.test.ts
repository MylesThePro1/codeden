import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentEventToNewEvent,
  type ErrorInfo,
  type Project,
  type ProviderInfo,
  type Session,
  type SessionLimited as SessionLimitedState,
  type UserInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import type { RunnerPort } from "../src/services/runner-port";
import type { SessionLauncher } from "../src/services/sessions/launcher";
import {
  createResumeGate,
  isSnoozed,
  type ResumeCheck,
  SessionLimited,
} from "../src/services/sessions/limited";
import { Outbox } from "../src/services/sessions/outbox";
import { QueueService } from "../src/services/sessions/queue";
import { SessionRepo } from "../src/services/sessions/repo";
import { SessionService, type SessionServiceDeps } from "../src/services/sessions/session-service";
import { sampleSession } from "./helpers";
import { createGithubEnv, type GithubEnv } from "./support/github-env";
import { removeTree } from "./support/remove-tree";

const T0 = Date.parse("2026-11-10T10:00:00.000Z");
const usageErr: ErrorInfo = {
  message: "Usage limit",
  kind: "usage_limit",
  retryable: true,
  retryAt: new Date(T0 + 3_600_000).toISOString(),
};

/** A clock and timers the test drives by hand: firing is explicit, never a real wait. */
class FakeClock {
  now = T0;
  private seq = 0;
  private timers = new Map<number, { fn: () => void; at: number }>();

  setTimer = (fn: () => void, ms: number): number => {
    const id = ++this.seq;
    this.timers.set(id, { fn, at: this.now + ms });
    return id;
  };

  clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  /** Move time on and fire everything due, earliest first (firing may arm the next). */
  async advance(ms: number): Promise<void> {
    this.now += ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, t]) => t.at <= this.now)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) return;
      this.timers.delete(due[0]);
      due[1].fn();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
  }

  pending(): number {
    return this.timers.size;
  }
}

describe("the resume gate (#89)", () => {
  const provider = {
    id: "fake",
    displayName: "Fake",
    models: [
      {
        id: "free-1",
        label: "Free One",
        isDefault: true,
        efforts: [],
        dataPolicy: { training: "may-train", retention: "unknown", source: null, checkedAt: null },
      },
    ],
  } as unknown as ProviderInfo;
  const blocking = { id: "p1", name: "secret", blockTrainingModels: true } as unknown as Project;
  const allowing = { ...blocking, blockTrainingModels: false };
  const session: Session = {
    ...sampleSession,
    provider: "fake",
    model: "free-1",
    projectId: "p1",
  };
  const gate = (over: {
    project?: Project | null;
    throws?: boolean;
    unavailable?: { reason: string; until: string | null } | null;
    benched?: { reason: string; until: string } | null;
  }) =>
    createResumeGate({
      projects: {
        get: () => {
          if (over.throws) throw new Error("gone");
          return (over.project ?? blocking) as Project;
        },
      },
      providerInfo: () => provider,
      providerUnavailable: () => over.unavailable ?? null,
      healthBenched: () => over.benched ?? null,
    });

  it("refuses a model that newly may train in a blocking project (policy is a hard gate)", () => {
    const check = gate({}).check(session);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.reason).toMatch(/Free One may train on what it is sent/);
      expect(check.reason).toMatch(/blocks models that may train/);
      expect(check.resetsAt).toBeNull();
    }
    // Even when the provider is also unhealthy, the policy reason is the one reported.
    const both = gate({ unavailable: { reason: "at its usage limit", until: null } }).check(
      session,
    );
    if (!both.ok) expect(both.reason).toMatch(/may train/);
  });

  it("allows the same model when the project allows may-train models (#81 semantics)", () => {
    expect(gate({ project: allowing }).check(session)).toEqual({ ok: true });
  });

  it("refuses an unhealthy provider with its reason and reset", () => {
    const until = new Date(T0 + 3_600_000).toISOString();
    expect(
      gate({ project: allowing, unavailable: { reason: "at its usage limit", until } }).check(
        session,
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringMatching(/Fake is at its usage limit/),
      resetsAt: until,
    });
  });

  it("refuses a model benched by the health registry (#80), with its bench expiry", () => {
    const until = new Date(T0 + 1_800_000).toISOString();
    expect(
      gate({ project: allowing, benched: { reason: "endpoint unavailable", until } }).check(
        session,
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringMatching(/Fake is benched \(endpoint unavailable\) until/),
      resetsAt: until,
    });
    // Availability quiet but benched still blocks; policy still wins over a bench.
    const both = gate({ benched: { reason: "usage limit", until } }).check(session);
    if (!both.ok) expect(both.reason).toMatch(/may train/);
  });

  it("passes when policy allows and the provider is healthy; a missing project does not block", () => {
    expect(gate({ project: allowing }).check(session)).toEqual({ ok: true });
    expect(gate({ throws: true }).check({ ...session, model: "other" })).toEqual({ ok: true });
  });
});

describe("SessionLimited", () => {
  let env: GithubEnv;
  let clock: FakeClock;
  let sent: Array<{ sessionId: string; text: string }>;
  let flushed: string[];
  let stoppedSessions: string[];
  let gateResult: ResumeCheck;
  let limited: SessionLimited;
  let turnNo = 0;

  const makeLimited = () =>
    new SessionLimited({
      store: env.store,
      repo: env.repo,
      gate: { check: () => gateResult },
      send: async (sessionId, input) => {
        sent.push({ sessionId, text: input.text });
      },
      flush: async (sessionId) => {
        flushed.push(sessionId);
      },
      stopSession: async (id) => {
        stoppedSessions.push(id);
        env.repo.update(id, (s) => ({ ...s, status: "stopped", limited: null }));
      },
      now: () => clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      pollMs: 60_000,
    });

  const newSession = () => {
    const s = env.addSession({ status: "running" });
    env.store.append([
      agentEventToNewEvent(s.id, { type: "thread.started", thread: { id: "t-root" } }),
      agentEventToNewEvent(s.id, {
        type: "turn.started",
        threadId: "t-root",
        turnId: `u${++turnNo}`,
      }),
      agentEventToNewEvent(s.id, {
        type: "turn.failed",
        threadId: "t-root",
        turnId: `u${turnNo}`,
        error: usageErr,
      }),
    ]);
    return { id: s.id, turnId: `u${turnNo}` };
  };

  const enter = (id: string, turnId: string) =>
    limited.enter(id, { turnId, error: usageErr, cause: "exhausted", retries: 3 });

  const noticeOf = (id: string, turnId: string) => {
    const item = env.repo.item(id, `limited-${turnId}`)?.item;
    return item?.kind === "notice" ? item : undefined;
  };

  beforeEach(() => {
    env = createGithubEnv();
    clock = new FakeClock();
    sent = [];
    flushed = [];
    stoppedSessions = [];
    gateResult = { ok: true };
    turnNo = 0;
    limited = makeLimited();
    limited.start();
  });
  afterEach(async () => {
    limited.stop();
    await env.close();
  });

  it("enters Limited with the reason and reset time, idempotently", () => {
    const { id, turnId } = newSession();
    enter(id, turnId);
    const first = env.repo.get(id).limited;
    expect(env.repo.get(id).status).toBe("idle");
    expect(first).toMatchObject({
      turnId,
      resetsAt: usageErr.retryAt,
      choice: null,
      snoozedUntil: null,
    });
    expect(noticeOf(id, turnId)?.message).toMatch(/Limited until the reset at/);
    expect(noticeOf(id, turnId)?.level).toBe("warning");
    // A restart replays the entry: the original state (and its time) stands.
    clock.now += 5_000;
    enter(id, turnId);
    expect(env.repo.get(id).limited).toEqual(first);
  });

  it("snooze holds sends until the reset, then lifts and flushes the queue", async () => {
    const { id, turnId } = newSession();
    enter(id, turnId);
    await limited.choose(id, "snooze");
    const snoozed = env.repo.get(id).limited;
    expect(snoozed).toMatchObject({ choice: "snooze", snoozedUntil: usageErr.retryAt });
    expect(isSnoozed(snoozed, clock.now)).toBe(true);
    expect(noticeOf(id, turnId)?.message).toMatch(/^Snoozed until the limit resets/);
    expect(clock.pending()).toBe(1);

    await clock.advance(3_600_000);
    expect(env.repo.get(id).limited ?? null).toBeNull();
    expect(flushed).toEqual([id]);
    expect(sent).toEqual([]); // a snooze lift sends no continue of its own
    expect(noticeOf(id, turnId)?.message).toMatch(/^Snooze ended:/);
  });

  it("a blocked snooze lift stays snoozed with the reason (nothing sent)", async () => {
    const { id, turnId } = newSession();
    enter(id, turnId);
    await limited.choose(id, "snooze");
    gateResult = {
      ok: false,
      reason: "Fake is at its usage limit until Tue 12:00",
      resetsAt: new Date(T0 + 7_200_000).toISOString(),
    };
    await clock.advance(3_600_000);
    expect(env.repo.get(id).limited).toMatchObject({
      choice: "snooze",
      blockedReason: "Fake is at its usage limit until Tue 12:00",
    });
    expect(sent).toEqual([]);
    expect(flushed).toEqual([]);
    expect(noticeOf(id, turnId)?.message).toMatch(/still blocked/);

    gateResult = { ok: true };
    await clock.advance(3_600_000);
    expect(env.repo.get(id).limited ?? null).toBeNull();
    expect(flushed).toEqual([id]);
  });

  it("resume at reset re-checks first: blocked refuses with the reason, healthy resumes", async () => {
    const { id, turnId } = newSession();
    enter(id, turnId);
    gateResult = { ok: false, reason: "Fake is at its usage limit", resetsAt: null };
    await limited.choose(id, "resume_at_reset");
    await clock.advance(3_600_000 + 60_000); // reset + margin: the check runs and refuses
    expect(env.repo.get(id).limited).toMatchObject({
      choice: "resume_at_reset",
      blockedReason: "Fake is at its usage limit",
    });
    expect(sent).toEqual([]);
    expect(noticeOf(id, turnId)?.message).toMatch(/^Resume refused: Fake is at its usage limit\./);
    expect(clock.pending()).toBe(1); // re-armed on the poll cadence (no reset known)

    gateResult = { ok: true };
    await clock.advance(60_000);
    expect(env.repo.get(id).limited ?? null).toBeNull();
    expect(sent).toEqual([
      {
        sessionId: id,
        text: "Previous turn stopped (usage limit reached); continue where you left off.",
      },
    ]);
    expect(noticeOf(id, turnId)?.message).toMatch(/^Resumed:/);
  });

  it("resume now is refused while blocked and resumes once the gate passes", async () => {
    const { id, turnId } = newSession();
    enter(id, turnId);
    gateResult = { ok: false, reason: "Free One may train on what it is sent", resetsAt: null };
    const refused = await limited.choose(id, "resume_now");
    expect(refused.limited).toMatchObject({
      blockedReason: "Free One may train on what it is sent",
    });
    expect(sent).toEqual([]);

    gateResult = { ok: true };
    const resumed = await limited.choose(id, "resume_now");
    expect(resumed.limited ?? null).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("stop ends the limited state and stops the session", async () => {
    const { id, turnId } = newSession();
    enter(id, turnId);
    const stopped = await limited.choose(id, "stop");
    expect(stoppedSessions).toEqual([id]);
    expect(stopped.status).toBe("stopped");
    expect(env.repo.get(id).limited ?? null).toBeNull();
    expect(noticeOf(id, turnId)?.message).toMatch(/^Stopped from the limited state\./);
  });

  it("refuses a choice for a session that is not limited", async () => {
    const { id } = newSession();
    await expect(limited.choose(id, "snooze")).rejects.toMatchObject({ code: "not_limited" });
  });

  it("a user's message ends the limited state (takeover)", () => {
    const { id, turnId } = newSession();
    enter(id, turnId);
    limited.userTookOver(id);
    expect(env.repo.get(id).limited ?? null).toBeNull();
    expect(noticeOf(id, turnId)?.message).toMatch(
      /^A new message was sent, so the limited state ended\./,
    );
  });

  it("restart preserves the limited state and re-arms its timer", async () => {
    const { id, turnId } = newSession();
    enter(id, turnId);
    await limited.choose(id, "resume_at_reset");
    const before = env.repo.get(id).limited;
    limited.stop();

    limited = makeLimited();
    limited.start();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(env.repo.get(id).limited).toEqual(before);
    expect(limited.pending()).toContain(id);

    await clock.advance(3_600_000 + 60_000);
    expect(env.repo.get(id).limited ?? null).toBeNull();
    expect(sent.length).toBeGreaterThan(0);
  });

  it("a timer clamped by setTimeout's limit re-arms instead of firing ahead of a far reset", async () => {
    const { id } = newSession();
    const farErr: ErrorInfo = {
      ...usageErr,
      retryAt: new Date(T0 + 40 * 86_400_000).toISOString(),
    };
    limited.enter(id, { turnId: `u${turnNo}`, error: farErr, cause: "no_reset", retries: 0 });
    await limited.choose(id, "snooze");
    expect(env.repo.get(id).limited?.snoozedUntil).toBe(farErr.retryAt);

    const maxTimer = 2 ** 31 - 1; // the clamp in arm(): the first fire is ~24.8 days early
    await clock.advance(maxTimer);
    expect(env.repo.get(id).limited).toMatchObject({ choice: "snooze" });
    expect(flushed).toEqual([]);
    expect(clock.pending()).toBe(1);

    await clock.advance(40 * 86_400_000 - maxTimer);
    expect(env.repo.get(id).limited ?? null).toBeNull();
    expect(flushed).toEqual([id]);
  });

  it("a snooze with no known reset probes on the poll cadence and lifts when healthy", async () => {
    const { id, turnId } = newSession();
    const transientErr: ErrorInfo = {
      message: "Scripted overload",
      kind: "transient",
      retryable: true,
    };
    limited.enter(id, { turnId, error: transientErr, cause: "exhausted", retries: 3 });
    expect(env.repo.get(id).limited?.resetsAt).toBeNull();
    await limited.choose(id, "snooze");
    expect(env.repo.get(id).limited).toMatchObject({ choice: "snooze", snoozedUntil: null });
    expect(clock.pending()).toBe(1); // the poll timer: snooze-unknown is not a forever hold

    gateResult = { ok: false, reason: "Fake is at its usage limit", resetsAt: null };
    await clock.advance(60_000);
    expect(env.repo.get(id).limited).toMatchObject({
      choice: "snooze",
      blockedReason: "Fake is at its usage limit",
    });
    expect(flushed).toEqual([]);

    gateResult = { ok: true };
    await clock.advance(60_000);
    expect(env.repo.get(id).limited ?? null).toBeNull();
    expect(flushed).toEqual([id]);
    expect(sent).toEqual([]);
  });

  it("a limited session never takes a factory session's place: entry needs idle", () => {
    const s = env.addSession({ status: "running" });
    limited.enter(s.id, { turnId: "u9", error: usageErr, cause: "disabled", retries: 0 });
    expect(env.repo.get(s.id).limited ?? null).toBeNull();
  });
});

describe("SessionService send gates under the limited state (#89)", () => {
  let dir: string;
  let database: Database;
  let store: EventStore;
  let repo: SessionRepo;
  let outbox: Outbox;
  let limited: SessionLimited;

  const input = (text: string): UserInput => ({ text, attachments: [] });
  const until = new Date(T0 + 3_600_000).toISOString();
  const limitedState = (choice: SessionLimitedState["choice"]): SessionLimitedState => ({
    turnId: "u1",
    error: usageErr,
    since: new Date(T0).toISOString(),
    resetsAt: usageErr.retryAt ?? null,
    choice,
    snoozedUntil: choice === "snooze" ? until : null,
  });

  function service() {
    const sent: string[] = [];
    const runner = {
      isConnected: () => true,
      providers: () => [],
      request: vi.fn(async (command: { name: string; input?: UserInput }) => {
        if (command.name === "session.send") sent.push(command.input?.text ?? "");
        return {};
      }),
    } as unknown as RunnerPort;
    const launcher = { fail: vi.fn(), resume: vi.fn() };
    const sessions = new SessionService({
      repo,
      runner,
      outbox,
      launcher: launcher as unknown as SessionLauncher,
      artifacts: {
        externalizeAttachments: (i: UserInput) => i,
        resolveAttachments: (i: UserInput) => i,
      },
      onLimitedTakeover: (id: string) => limited.userTookOver(id),
      tokens: { revokeSession: () => {} },
      inbox: { dismissRequestsForSession: () => {} },
    } as unknown as SessionServiceDeps);
    return { sessions, sent };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "codeden-limited-"));
    database = openDatabase(join(dir, "codeden.db"));
    store = new EventStore(database.db);
    const session: Session = {
      ...sampleSession,
      id: "s1",
      status: "idle",
      rootThreadId: "t-root",
    };
    store.append([{ type: "session.created", sessionId: "s1", payload: { session } }]);
    repo = new SessionRepo(database.db, store);
    outbox = new Outbox(database.db, store);
    limited = new SessionLimited({
      store,
      repo,
      gate: { check: () => ({ ok: true }) },
      send: async () => {},
      flush: async () => {},
      stopSession: async () => {},
    });
  });

  afterEach(async () => {
    limited.stop();
    database.close();
    await removeTree(dir);
  });

  it("a snoozed session queues sends instead of sending, and holds its queue", async () => {
    // The snooze is in the future relative to the real clock used by Date.now().
    const farFuture = new Date(Date.now() + 3_600_000).toISOString();
    repo.update("s1", (s) => ({
      ...s,
      limited: { ...limitedState("snooze"), snoozedUntil: farFuture },
    }));
    const { sessions, sent } = service();

    const queued = await sessions.send("s1", { input: input("hello"), whenBusy: "queue" });
    expect(queued.status).toBe("queued");
    expect(sent).toEqual([]);
    expect(outbox.list("s1").map((m) => m.input.text)).toEqual(["hello"]);

    await sessions.flushOutbox("s1");
    expect(sent).toEqual([]);
    expect(outbox.list("s1")).toHaveLength(1);

    // Another sender's message waits too, even when not snoozed.
    repo.update("s1", (s) => ({ ...s, limited: limitedState(null) }));
    const held = await sessions.send("s1", { input: input("from pm"), whenBusy: "queue" }, "pm");
    expect(held.status).toBe("queued");
    expect(sent).toEqual([]);
  });

  it("the user's own message ends the limited state and is sent", async () => {
    repo.update("s1", (s) => ({ ...s, limited: limitedState("resume_at_reset") }));
    const { sessions, sent } = service();
    const result = await sessions.send("s1", {
      input: input("my next instruction"),
      whenBusy: "queue",
    });
    expect(result.status).toBe("sent");
    expect(sent).toEqual(["my next instruction"]);
    expect(repo.get("s1").limited ?? null).toBeNull();
  });

  it("send-now on a queued message ends the limited state and delivers it", async () => {
    const farFuture = new Date(Date.now() + 3_600_000).toISOString();
    for (const limited of [
      limitedState(null),
      { ...limitedState("snooze"), snoozedUntil: farFuture },
    ]) {
      repo.update("s1", (s) => ({ ...s, status: "idle", limited }));
      const { sessions, sent } = service();
      const queue = new QueueService({
        outbox,
        repo,
        sessions,
        artifacts: { artifactForPath: () => undefined },
        providers: () => [],
      });
      const message = outbox.push("s1", input("stuck"));
      await expect(queue.sendNow("s1", message.id)).resolves.toEqual({ status: "sent" });
      expect(sent).toEqual(["stuck"]);
      expect(repo.get("s1").limited ?? null).toBeNull();
    }
  });

  it("a normal stop also clears the limited state", async () => {
    repo.update("s1", (s) => ({ ...s, limited: limitedState("snooze") }));
    const { sessions } = service();
    const stopped = await sessions.stop("s1");
    expect(stopped.status).toBe("stopped");
    expect(stopped.limited ?? null).toBeNull();
    expect(repo.get("s1").limited ?? null).toBeNull();
  });

  it("queued messages deliver again once the limited state clears", async () => {
    repo.update("s1", (s) => ({ ...s, limited: limitedState("snooze") }));
    const { sessions, sent } = service();
    outbox.push("s1", input("waiting one"));
    await sessions.flushOutbox("s1");
    expect(sent).toEqual([]);

    repo.update("s1", (s) => ({ ...s, limited: null }));
    await sessions.flushOutbox("s1");
    expect(sent).toEqual(["waiting one"]);
    expect(outbox.list("s1")).toEqual([]);
  });
});
