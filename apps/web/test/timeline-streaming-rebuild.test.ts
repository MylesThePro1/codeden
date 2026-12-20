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
});
