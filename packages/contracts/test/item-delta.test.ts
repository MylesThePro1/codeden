import { describe, expect, it } from "vitest";
import { applyItemDelta, type Item } from "../src";

const assistant: Item = { id: "a1", kind: "assistant_message", status: "in_progress", text: "Hi" };
const reasoning: Item = { id: "r1", kind: "reasoning", status: "in_progress", text: "" };
const plan: Item = { id: "p1", kind: "plan", status: "in_progress", text: "" };
const toolCall: Item = {
  id: "t1",
  kind: "tool_call",
  toolKind: "other",
  toolName: "Bash",
  status: "in_progress",
};
const notice: Item = { id: "n1", kind: "notice", status: "completed", level: "info", message: "m" };

describe("applyItemDelta", () => {
  it("appends text to messages, reasoning and plans, and leaves other kinds unchanged", () => {
    for (const item of [assistant, reasoning, plan]) {
      expect(applyItemDelta(item, { type: "text", text: "!" }, 100)).toEqual({
        ...item,
        text: `${item.text}!`,
      });
    }
    expect(applyItemDelta(notice, { type: "text", text: "!" }, 100)).toBe(notice);
  });

  it("appends reasoning summaries only to reasoning items", () => {
    const next = applyItemDelta(reasoning, { type: "reasoning_summary", text: "sum" }, 100);
    expect(next.kind === "reasoning" && next.summary).toBe("sum");
    expect(applyItemDelta(assistant, { type: "reasoning_summary", text: "sum" }, 100)).toBe(
      assistant,
    );
  });

  it("caps tool output at the limit it is given", () => {
    const small = applyItemDelta(toolCall, { type: "tool_output", text: "0123456789" }, 5);
    expect(small.kind === "tool_call" && small.output).toEqual({
      text: "56789",
      truncated: true,
      totalBytes: 10,
    });
    const large = applyItemDelta(toolCall, { type: "tool_output", text: "0123456789" }, 100);
    expect(large.kind === "tool_call" && large.output).toEqual({
      text: "0123456789",
      truncated: false,
      totalBytes: 10,
    });
    expect(applyItemDelta(notice, { type: "tool_output", text: "x" }, 5)).toBe(notice);
  });

  it("ignores streamed tool input", () => {
    expect(applyItemDelta(toolCall, { type: "tool_input", partialJson: '{"a"' }, 100)).toBe(
      toolCall,
    );
  });
});
