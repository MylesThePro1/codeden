import type {
  RunnerConnectionStatus,
  SessionSnapshot,
  TranscriptMessage,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptWatchMessage } from "@/lib/api/client";
import { rankMentions } from "@/lib/api/http-client";
import { RealtimeSocket } from "@/lib/api/realtime-socket";
import { openTerminalSocket } from "@/lib/api/terminal-channel";
import { buildFileTree } from "@/lib/file-tree";
import { runnerStatusText } from "@/lib/runner-status";
import { applyTranscriptMessage } from "@/lib/transcript/apply-transcript";
import { transcriptFromSnapshot } from "@/lib/transcript/reducer";
import { buildTimeline } from "@/lib/transcript/timeline";

/** Minimal WebSocket double: records sent frames, lets the test push server frames. */
class FakeSocket {
  static instances: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data.startsWith("{") ? JSON.parse(data) : data);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  push(msg: unknown) {
    this.onmessage?.({ data: typeof msg === "string" ? msg : JSON.stringify(msg) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
}

const ts = "2026-11-07T10:00:00.000Z";

beforeEach(() => {
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("RealtimeSocket", () => {
  it("subscribes without agent events, watches sessions, and resumes from the last seq", () => {
    const socket = new RealtimeSocket("ws://127.0.0.1:1/ws");
    const global: unknown[] = [];
    const watched: TranscriptWatchMessage[] = [];
    socket.subscribe(5, (m) => global.push(m));
    socket.watch("s1", 7, (m) => watched.push(m));
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    expect(ws.sent).toEqual([
      { type: "subscribe", fromSeq: 5, agentEvents: false },
      { type: "watch_session", sessionId: "s1", fromSeq: 7 },
    ]);

    ws.push({
      type: "events",
      events: [{ seq: 9, sessionId: null, type: "x.unknown", payload: {}, ts }],
    });
    ws.push({ type: "transcript", sessionId: "s1", seq: 12, threads: [], turns: [], items: [] });
    expect(global).toHaveLength(1);
    expect(watched).toHaveLength(1);

    ws.drop();
    vi.advanceTimersByTime(600);
    const again = FakeSocket.instances[1];
    if (!again) throw new Error("no reconnect");
    again.open();
    expect(again.sent).toEqual([
      { type: "subscribe", fromSeq: 9, agentEvents: false },
      { type: "watch_session", sessionId: "s1", fromSeq: 12 },
    ]);
  });

  it("closes a socket the server accepts but never greets, so it reconnects", () => {
    const socket = new RealtimeSocket("ws://x/ws");
    const states: string[] = [];
    socket.onState((s) => states.push(s));
    socket.subscribe(0, () => {});
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    // No `hello` within the greeting window: the socket is closed (a real one then fires
    // onclose) instead of sitting in "connecting" for ever.
    vi.advanceTimersByTime(10_001);
    expect(ws.readyState).toBe(3);
    ws.drop();
    vi.advanceTimersByTime(600);
    expect(FakeSocket.instances[1]).toBeDefined();
    expect(states).not.toContain("open");
  });

  it("does not close a socket that greets in time", () => {
    const socket = new RealtimeSocket("ws://x/ws");
    const states: string[] = [];
    socket.onState((s) => states.push(s));
    socket.subscribe(0, () => {});
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    ws.push({ type: "hello", protocolVersion: 1, serverVersion: "test", seq: 0 });
    expect(states).toContain("open");
    vi.advanceTimersByTime(20_000);
    expect(ws.readyState).toBe(1);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("closes a half-open socket whose ping gets no pong, then reconnects and resubscribes", () => {
    const socket = new RealtimeSocket("ws://x/ws");
    socket.subscribe(3, () => {});
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    ws.push({ type: "hello", protocolVersion: 1, serverVersion: "test", seq: 0 });
    // The heartbeat pings while subscribed...
    vi.advanceTimersByTime(25_000);
    expect(ws.sent).toContainEqual({ type: "ping", id: "1" });
    expect(ws.readyState).toBe(1);
    // ...and with no pong (the peer vanished without closing), the socket is closed so the
    // backoff reconnect runs instead of sitting "open" on a dead connection (#65).
    vi.advanceTimersByTime(10_001);
    expect(ws.readyState).toBe(3);
    ws.drop();
    vi.advanceTimersByTime(600);
    const again = FakeSocket.instances[1];
    if (!again) throw new Error("no reconnect");
    again.open();
    expect(again.sent).toContainEqual({ type: "subscribe", fromSeq: 3, agentEvents: false });
  });

  it("keeps a socket whose pings are answered with pongs", () => {
    const socket = new RealtimeSocket("ws://x/ws");
    socket.subscribe(0, () => {});
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    ws.push({ type: "hello", protocolVersion: 1, serverVersion: "test", seq: 0 });
    vi.advanceTimersByTime(25_000);
    ws.push({ type: "pong", id: "1" });
    vi.advanceTimersByTime(25_000);
    expect(ws.sent).toContainEqual({ type: "ping", id: "2" });
    ws.push({ type: "pong", id: "2" });
    vi.advanceTimersByTime(9_999);
    expect(ws.readyState).toBe(1);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("clears the heartbeat timers on unsubscribe", () => {
    const socket = new RealtimeSocket("ws://x/ws");
    const unsubscribe = socket.subscribe(0, () => {});
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    ws.push({ type: "hello", protocolVersion: 1, serverVersion: "test", seq: 0 });
    vi.advanceTimersByTime(25_000);
    expect(ws.sent).toContainEqual({ type: "ping", id: "1" });
    unsubscribe();
    const sent = ws.sent.length;
    vi.advanceTimersByTime(120_000);
    expect(ws.sent).toHaveLength(sent);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("keeps a successor socket's greeting timer when the old socket finally closes", () => {
    const socket = new RealtimeSocket("ws://x/ws");
    const unsubscribe = socket.subscribe(0, () => {});
    const first = FakeSocket.instances[0];
    if (!first) throw new Error("no socket");
    first.open();
    unsubscribe();
    socket.subscribe(0, () => {});
    const second = FakeSocket.instances[1];
    if (!second) throw new Error("no second socket");
    second.open();
    // The replaced socket's late close must not cancel the current socket's greeting timer.
    first.drop();
    vi.advanceTimersByTime(10_001);
    expect(second.readyState).toBe(3);
  });

  it("unwatches when the last listener leaves", () => {
    const socket = new RealtimeSocket("ws://x/ws");
    socket.subscribe(0, () => {});
    const a = socket.watch("s1", 0, () => {});
    const b = socket.watch("s1", 0, () => {});
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    ws.sent = [];
    a();
    expect(ws.sent).toEqual([]);
    b();
    expect(ws.sent).toEqual([{ type: "unwatch_session", sessionId: "s1" }]);
  });
});

describe("runner status text", () => {
  const draining: RunnerConnectionStatus = {
    state: "draining",
    runnerId: "r1",
    version: "0.0.0-old",
    providers: [],
    lastError: null,
  };

  it("names a draining runner as a planned restart, not a failure (#66)", () => {
    expect(runnerStatusText("open", draining)).toEqual({
      tone: "waiting",
      label: "Runner draining for restart…",
      detail: "Runner draining for restart…",
    });
    expect(
      runnerStatusText("open", {
        ...draining,
        lastError: "Runner version 0.0.0-old differs from server 1.0.0",
      })?.detail,
    ).toContain("differs from server");
  });
});

describe("terminal channel", () => {
  it("buffers input until opened and splits control frames from output", () => {
    const ch = openTerminalSocket("ws://x", { sessionId: "s1", command: "echo hi" });
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    expect(ws.url).toBe("ws://x/ws/pty?sessionId=s1&command=echo+hi");
    const out: string[] = [];
    const events: unknown[] = [];
    ch.onData((d) => out.push(d));
    ch.onEvent((e) => events.push(e));
    ch.write("ls\r");
    ws.readyState = 1;
    expect(ws.sent).toEqual([]);
    ws.push(`\u0000${JSON.stringify({ type: "opened", ptyId: "pty-1", pid: 3, attached: false })}`);
    expect(ws.sent).toEqual([{ type: "input", data: "ls\r" }]);
    ws.push("hello\r\n");
    expect(out).toEqual(["hello\r\n"]);
    expect(events).toEqual([{ type: "opened", ptyId: "pty-1", attached: false }]);
  });
});

describe("transcript watch", () => {
  const snap: SessionSnapshot = {
    seq: 3,
    session: {
      id: "s1",
      projectId: "p",
      role: "agent",
      parentSessionId: null,
      startedBy: { kind: "user" },
      purpose: "x",
      workKey: "request:x",
      scope: { projectId: "p" },
      progress: null,
      title: null,
      provider: "fake",
      model: null,
      effort: null,
      autonomy: "auto",
      status: "running",
      cwd: "/tmp",
      worktreePath: null,
      branch: null,
      baseBranch: null,
      issue: null,
      pr: null,
      resumeToken: null,
      runnerId: null,
      automationRunId: null,
      rootThreadId: "t1",
      createdAt: ts,
      updatedAt: ts,
      endedAt: null,
    } as SessionSnapshot["session"],
    threads: [
      {
        id: "t1",
        sessionId: "s1",
        parentThreadId: null,
        parentItemId: null,
        title: null,
        agentType: null,
        createdAt: ts,
      },
    ],
    turns: [
      {
        id: "u1",
        threadId: "t1",
        sessionId: "s1",
        status: "running",
        startedAt: ts,
        completedAt: null,
        error: null,
      },
    ],
    items: [
      {
        sessionId: "s1",
        threadId: "t1",
        turnId: "u1",
        position: 2,
        item: { id: "a", kind: "assistant_message", status: "in_progress", text: "Hel" },
        createdAt: ts,
        updatedAt: ts,
      },
    ],
    earlierTurns: 0,
  };

  it("replaces rows by id and orders new items by position", () => {
    const state = transcriptFromSnapshot(snap);
    const msg: TranscriptMessage = {
      type: "transcript",
      sessionId: "s1",
      seq: 8,
      threads: [],
      turns: [
        {
          ...snap.turns[0],
          status: "completed",
          completedAt: ts,
        } as TranscriptMessage["turns"][number],
      ],
      items: [
        {
          ...(snap.items[0] as TranscriptMessage["items"][number]),
          item: { id: "a", kind: "assistant_message", status: "completed", text: "Hello" },
        },
        {
          sessionId: "s1",
          threadId: "t1",
          turnId: "u1",
          position: 1,
          item: {
            id: "u",
            kind: "user_message",
            status: "completed",
            input: { text: "hi", attachments: [] },
          },
          createdAt: ts,
          updatedAt: ts,
        },
      ],
    };
    const next = applyTranscriptMessage(state, msg);
    expect(next.seq).toBe(8);
    expect(next.threads.t1?.itemIds).toEqual(["u", "a"]);
    expect(next.items.a?.item).toMatchObject({ text: "Hello" });
    expect(next.turns.u1?.status).toBe("completed");
    expect(state.threads.t1?.itemIds).toEqual(["a"]);
  });

  it("keeps each turn's fork point as turns finish live", () => {
    const turn = (id: string, patch: object) =>
      ({ ...snap.turns[0], id, ...patch }) as TranscriptMessage["turns"][number];
    const say = (turnId: string, position: number) =>
      ({
        sessionId: "s1",
        threadId: "t1",
        turnId,
        position,
        item: { id: `m-${turnId}`, kind: "assistant_message", status: "completed", text: turnId },
        createdAt: ts,
        updatedAt: ts,
      }) as TranscriptMessage["items"][number];
    const message = (seq: number, turns: TranscriptMessage["turns"], items = [] as never[]) =>
      ({
        type: "transcript",
        sessionId: "s1",
        seq,
        threads: [],
        turns,
        items,
      }) as TranscriptMessage;

    // The hydrated turn u1 finishes, then u2 runs and finishes, then u3 starts.
    let state = transcriptFromSnapshot(snap);
    state = applyTranscriptMessage(
      state,
      message(8, [turn("u1", { status: "completed", completedAt: ts, forkPoint: "fp-1" })]),
    );
    state = applyTranscriptMessage(
      state,
      message(9, [turn("u2", { status: "completed", completedAt: ts, forkPoint: "fp-2" })], [
        say("u2", 3),
      ] as never[]),
    );
    state = applyTranscriptMessage(
      state,
      message(10, [turn("u3", { status: "running", completedAt: null, forkPoint: null })], [
        say("u3", 4),
      ] as never[]),
    );

    expect(state.turns.u1?.forkPoint).toBe("fp-1");
    expect(state.turns.u2?.forkPoint).toBe("fp-2");
    const ends = buildTimeline(state, "t1").flatMap((r) =>
      r.type === "turn-end" ? [[r.turn.id, r.turn.forkPoint, r.latest]] : [],
    );
    expect(ends).toEqual([
      ["u1", "fp-1", false],
      ["u2", "fp-2", false],
    ]);
  });
});

describe("files", () => {
  const list = {
    root: "/w",
    truncated: false,
    entries: [
      { path: "src", kind: "dir" as const },
      { path: "src/a.ts", kind: "file" as const },
      { path: "README.md", kind: "file" as const },
    ],
  };

  it("builds a tree with git badges", () => {
    const tree = buildFileTree(list.entries, [
      { path: "src/a.ts", status: "M" },
      { path: "README.md", status: "??" },
    ]);
    expect(tree.map((n) => n.path)).toEqual(["src", "README.md"]);
    expect(tree[0]?.children?.[0]).toMatchObject({ path: "src/a.ts", status: "modified" });
    expect(tree[1]?.status).toBe("added");
  });

  it("ranks @ mentions shortest first", () => {
    expect(rankMentions(list, "a").map((m) => m.path)).toEqual(["src/a.ts", "README.md"]);
  });
});
