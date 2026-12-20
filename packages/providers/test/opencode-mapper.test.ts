import { AgentEvent } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { OpenCodeEventMapper } from "../src/opencode/mapper";

const ROOT = "root-session";
const CHILD = "child-session";

function setup() {
  const events: AgentEvent[] = [];
  const mapper = new OpenCodeEventMapper({
    sessionId: "s1",
    emit: (e) => events.push(AgentEvent.parse(e)),
    tools: { cwd: process.cwd(), mcpServers: [] },
  });
  mapper.rootSession = ROOT;
  mapper.beginTurn("turn-1");
  return { mapper, events };
}

function tool(
  mapper: OpenCodeEventMapper,
  sessionID: string,
  id: string,
  name: string,
  input: Record<string, unknown>,
): void {
  const assistantMessageID = `msg-${id}`;
  mapper.handle({
    type: "session.tool.input.started",
    data: { sessionID, assistantMessageID, id, name },
  });
  mapper.handle({
    type: "session.tool.called",
    data: { sessionID, assistantMessageID, id, input },
  });
}

const todoEvents = (events: AgentEvent[], type: AgentEvent["type"]) =>
  events.filter(
    (e): e is Extract<AgentEvent, { item: unknown }> =>
      e.type === type && "item" in e && e.item.kind === "todo_list",
  );

describe("OpenCodeEventMapper todo lists", () => {
  it("keeps one todo list per thread and closes each at its thread's end", () => {
    const { mapper, events } = setup();
    tool(mapper, ROOT, "call-root", "todowrite", {
      todos: [{ content: "Root task", status: "in_progress" }],
    });
    tool(mapper, ROOT, "call-sub", "subagent", { description: "Explore", prompt: "look" });
    mapper.handle({ type: "session.created", data: { sessionID: CHILD, parentID: ROOT } });
    tool(mapper, CHILD, "call-child", "todowrite", {
      todos: [{ content: "Child task", status: "in_progress" }],
    });

    const started = todoEvents(events, "item.started");
    expect(started.map((e) => e.threadId)).toEqual(["s1:thread-root", "s1:thread-call-sub"]);
    expect(started.map((e) => (e.item.kind === "todo_list" ? e.item.todos[0]?.text : ""))).toEqual([
      "Root task",
      "Child task",
    ]);
    expect(todoEvents(events, "item.updated")).toEqual([]);

    tool(mapper, ROOT, "call-root-2", "todowrite", {
      todos: [{ content: "Root task", status: "completed" }],
    });
    const updated = todoEvents(events, "item.updated");
    expect(updated.map((e) => e.threadId)).toEqual(["s1:thread-root"]);
    expect(updated[0]?.item).toMatchObject({ id: "todos-turn-1", todos: [{ text: "Root task" }] });

    mapper.endTurn({ type: "completed" });
    const completed = todoEvents(events, "item.completed");
    expect(completed.map((e) => e.threadId).sort()).toEqual([
      "s1:thread-call-sub",
      "s1:thread-root",
    ]);
    expect(completed.map((e) => e.item.status)).toEqual(["completed", "completed"]);
    // Each thread's todo closes before its own turn does.
    const at = (match: (e: AgentEvent) => boolean) => events.findIndex(match);
    expect(
      at(
        (e) =>
          e.type === "item.completed" &&
          e.item.kind === "todo_list" &&
          e.threadId.includes("call-sub"),
      ),
    ).toBeLessThan(at((e) => e.type === "turn.completed" && e.threadId.includes("call-sub")));
  });
});
