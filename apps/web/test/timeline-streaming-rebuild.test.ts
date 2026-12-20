import type { AgentEvent } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { applyAgentEvent, emptyTranscript } from "@/lib/transcript/reducer";
import { buildTimeline } from "@/lib/transcript/timeline";

const T = "t1";

function run(events: AgentEvent[]) {
  return events.reduce(
    (s, e, i) =>
      applyAgentEvent(s, e, {
        seq: i + 1,
        ts: `2026-11-07T10:00:${String(i).padStart(2, "0")}.000Z`,
      }),
    emptyTranscript("s1"),
  );
}

describe("streaming rebuild (issue #390)", () => {
  it("keeps rows of unchanged turns when a delta arrives in another turn", () => {
    // Two completed turns, then a running turn with a streaming assistant message.
    const before = run([
      { type: "thread.started", thread: { id: T } },
      // turn 1 (completed)
      { type: "turn.started", threadId: T, turnId: "turn-old-1" },
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-old-1",
        item: {
          id: "u1",
          kind: "user_message",
          status: "completed",
          input: { text: "first", attachments: [] },
        },
      },
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-old-1",
        item: { id: "a1", kind: "assistant_message", status: "completed", text: "reply 1" },
      },
      { type: "turn.completed", threadId: T, turnId: "turn-old-1" },
      // turn 2 (completed)
      { type: "turn.started", threadId: T, turnId: "turn-old-2" },
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-old-2",
        item: {
          id: "u2",
          kind: "user_message",
          status: "completed",
          input: { text: "second", attachments: [] },
        },
      },
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-old-2",
        item: { id: "a2", kind: "assistant_message", status: "completed", text: "reply 2" },
      },
      { type: "turn.completed", threadId: T, turnId: "turn-old-2" },
      // turn 3 (running, streaming)
      { type: "turn.started", threadId: T, turnId: "turn-live" },
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-live",
        item: {
          id: "u3",
          kind: "user_message",
          status: "completed",
          input: { text: "third", attachments: [] },
        },
      },
      {
        type: "item.started",
        threadId: T,
        turnId: "turn-live",
        item: { id: "a3", kind: "assistant_message", status: "in_progress", text: "Hel" },
      },
    ]);

    const rowsBefore = buildTimeline(before, T);

    const after = applyAgentEvent(
      before,
      {
        type: "item.delta",
        threadId: T,
        turnId: "turn-live",
        itemId: "a3",
        delta: { type: "text", text: "lo" },
      },
      { seq: 100, ts: "2026-11-07T10:01:00.000Z" },
    );
    const rowsAfter = buildTimeline(after, T);

    // Rows belonging to the completed turns must not be rebuilt when only the live turn changed.
    const isOldTurnRow = (r: (typeof rowsBefore)[number]) =>
      !(
        r.type === "working" ||
        (r.type === "assistant" && r.item.id === "a3") ||
        (r.type === "user" && r.item.id === "u3") ||
        (r.type === "work" && (r as { turnId?: string }).turnId === "turn-live")
      );

    const oldBefore = rowsBefore.filter(isOldTurnRow);
    const oldAfter = rowsAfter.filter(isOldTurnRow);

    expect(oldAfter.length).toBeGreaterThan(0);
    expect(oldAfter).toHaveLength(oldBefore.length);
    // unchanged turns keep their row objects (no full-timeline rebuild per token)
    for (let i = 0; i < oldBefore.length; i++) {
      expect(oldAfter[i]).toBe(oldBefore[i]);
    }
  });

  it("keeps a late item posted into an older turn after a newer turn started", () => {
    const before = run([
      { type: "thread.started", thread: { id: T } },
      { type: "turn.started", threadId: T, turnId: "turn-1" },
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-1",
        item: {
          id: "u1",
          kind: "user_message",
          status: "completed",
          input: { text: "first", attachments: [] },
        },
      },
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-1",
        item: { id: "a1", kind: "assistant_message", status: "completed", text: "reply 1" },
      },
      { type: "turn.completed", threadId: T, turnId: "turn-1" },
      { type: "turn.started", threadId: T, turnId: "turn-2" },
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-2",
        item: {
          id: "u2",
          kind: "user_message",
          status: "completed",
          input: { text: "second", attachments: [] },
        },
      },
      {
        type: "item.started",
        threadId: T,
        turnId: "turn-2",
        item: { id: "a2", kind: "assistant_message", status: "in_progress", text: "..." },
      },
    ]);

    // A late notice lands in turn 1 after turn 2 started (e.g. a background command started in
    // turn 1 finished during turn 2 and posts into turn 1).
    const after = applyAgentEvent(
      before,
      {
        type: "item.completed",
        threadId: T,
        turnId: "turn-1",
        item: {
          id: "late",
          kind: "notice",
          status: "completed",
          level: "info",
          message: "command finished",
        },
      },
      { seq: 100, ts: "2026-11-07T10:05:00.000Z" },
    );

    const rows = buildTimeline(after, T);
    const keys = rows.map((r) => r.key);
    expect(keys).toContain("late");
    expect(keys.filter((k) => k === "end:turn-1")).toHaveLength(1);
    expect(keys.filter((k) => k === "working:turn-2")).toHaveLength(1);
  });

  it("does not grow rebuild work with unchanged turns on a delta", () => {
    const measure = (turnCount: number) => {
      let state = emptyTranscript(`s-${turnCount}`);
      let seq = 0;
      const ts = "2026-11-07T10:00:00.000Z";
      const ev = (e: AgentEvent) => {
        state = applyAgentEvent(state, e, { seq: ++seq, ts });
      };

      ev({ type: "thread.started", thread: { id: T } });
      for (let i = 0; i < turnCount; i++) {
        const turn = `turn-${i}`;
        ev({ type: "turn.started", threadId: T, turnId: turn });
        ev({
          type: "item.completed",
          threadId: T,
          turnId: turn,
          item: {
            id: `u-${i}`,
            kind: "user_message",
            status: "completed",
            input: { text: `m${i}`, attachments: [] },
          },
        });
        ev({
          type: "item.completed",
          threadId: T,
          turnId: turn,
          item: { id: `a-${i}`, kind: "assistant_message", status: "completed", text: `r${i}` },
        });
        ev({ type: "turn.completed", threadId: T, turnId: turn });
      }
      ev({ type: "turn.started", threadId: T, turnId: "live" });
      ev({
        type: "item.completed",
        threadId: T,
        turnId: "live",
        item: {
          id: "u-live",
          kind: "user_message",
          status: "completed",
          input: { text: "go", attachments: [] },
        },
      });
      ev({
        type: "item.started",
        threadId: T,
        turnId: "live",
        item: { id: "a-live", kind: "assistant_message", status: "in_progress", text: "Hi" },
      });
      buildTimeline(state, T); // prime cache

      let reads = 0;
      const items = new Proxy(state.items, {
        get(target, prop, receiver) {
          if (typeof prop === "string") reads++;
          return Reflect.get(target, prop, receiver);
        },
      });
      const next = applyAgentEvent(
        state,
        {
          type: "item.delta",
          threadId: T,
          turnId: "live",
          itemId: "a-live",
          delta: { type: "text", text: "!" },
        },
        { seq: ++seq, ts },
      );
      buildTimeline({ ...next, items } as typeof next, T);
      return reads;
    };

    const small = measure(5);
    const large = measure(200);
    expect(large).toBe(small);
  });
});
