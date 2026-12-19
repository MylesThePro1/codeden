import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { CodexSession } from "../src/codex/session";

const base: SessionOptions = {
  sessionId: "s1",
  role: "agent",
  cwd: tmpdir(),
  autonomy: "auto",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
};

const fakeCodex = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-codex", "app-server.mjs"),
};

const sessions: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  delete process.env.FAKE_CODEX_TURN;
});

const settle = () => new Promise((r) => setTimeout(r, 20));

function collect(events: AsyncIterable<AgentEvent>): AgentEvent[] {
  const seen: AgentEvent[] = [];
  void (async () => {
    for await (const e of events) seen.push(e);
  })();
  return seen;
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await settle();
  }
}

const indexOfAnswer = (events: AgentEvent[]) =>
  events.findIndex((e) => e.type === "item.completed" && e.item.kind === "assistant_message");
const indexOfEnd = (events: AgentEvent[]) => events.findIndex((e) => e.type === "turn.completed");

// Each test drives a fake Codex process, which takes seconds to start on a busy machine.
describe("Codex turn end", { timeout: 30_000 }, () => {
  it("ends a turn Codex reported idle without turn/completed, from its stored status", async () => {
    process.env.FAKE_CODEX_TURN = "no-complete";
    const session = new CodexSession(base, { executable: fakeCodex });
    sessions.push(session);
    const events = collect(session.events);
    await session.start();
    await session.send({ text: "go", attachments: [] });

    await waitFor(() => events.some((e) => e.type === "turn.completed"));
    // The final answer was shown, then the turn closed: the session isn't left working.
    expect(indexOfAnswer(events)).toBeGreaterThanOrEqual(0);
    expect(indexOfEnd(events)).toBeGreaterThan(indexOfAnswer(events));
    expect(events.filter((e) => e.type === "turn.completed")).toHaveLength(1);
  });

  it("never ends a turn on an intermediate idle status while Codex still has it running", async () => {
    process.env.FAKE_CODEX_TURN = "idle-early";
    const session = new CodexSession(base, { executable: fakeCodex });
    sessions.push(session);
    const events = collect(session.events);
    await session.start();
    await session.send({ text: "go", attachments: [] });

    await waitFor(() => events.some((e) => e.type === "turn.completed"));
    // The idle status came before the final answer; the stored turn was still in progress then,
    // so the turn ended only with its own turn/completed, after the answer.
    expect(indexOfAnswer(events)).toBeGreaterThanOrEqual(0);
    expect(indexOfEnd(events)).toBeGreaterThan(indexOfAnswer(events));
    expect(events.filter((e) => e.type === "turn.started")).toHaveLength(1);
    expect(events.filter((e) => e.type === "turn.completed")).toHaveLength(1);
  });
});
