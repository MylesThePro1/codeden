import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import type { ProviderSession } from "../src/adapter";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FreecodeAdapter } from "../src/freecode/adapter";
import { ProcessUiHelper } from "../src/freecode/ui";

const helperPath = fileURLToPath(new URL("../support/freecode-ui-helper.mjs", import.meta.url));

let home: string;

const options = (extra: Partial<SessionOptions> = {}): SessionOptions => ({
  sessionId: "s1",
  role: "agent",
  cwd: home,
  model: "helium",
  autonomy: "full",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
  ...extra,
});

async function withEnv(env: Record<string, string>, fn: () => Promise<void>): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) saved[k] = process.env[k];
  for (const k of Object.keys(env)) process.env[k] = env[k];
  try {
    await fn();
  } finally {
    for (const k of Object.keys(env)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const untilEnd = async (events: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> => {
  const seen: AgentEvent[] = [];
  for (;;) {
    const { value, done } = await events.next();
    if (done) return seen;
    seen.push(value);
    if (/^turn\.(completed|failed|interrupted)$/.test(value.type)) return seen;
  }
};

const lastTurnEnd = (seen: AgentEvent[]) => {
  const last = seen.at(-1);
  if (!last || !/^turn\.(completed|failed|interrupted)$/.test(last.type)) {
    throw new Error("expected a turn end event");
  }
  return last;
};

const turnError = (seen: AgentEvent[]) => {
  const last = lastTurnEnd(seen);
  if (last.type !== "turn.failed") throw new Error("expected turn.failed");
  return last.error;
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "freecode-ui-"));
});
afterEach(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));

const makeAdapter = (helper: ProcessUiHelper) =>
  new FreecodeAdapter({
    home,
    app: { path: null, lock: null },
    transport: "ui",
    helper,
  });

const send = async (session: ProviderSession, text: string) => {
  await session.send({ text, attachments: [] });
};

it("sends a message through the app's own chat window", async () => {
  await withEnv({}, async () => {
    const helper = new ProcessUiHelper(process.execPath, [helperPath]);
    const session = await makeAdapter(helper).openSession(options());
    const events = session.events[Symbol.asyncIterator]();
    await send(session, "Fix the title");
    const seen = await untilEnd(events);
    expect(lastTurnEnd(seen).type).toBe("turn.completed");
    await session.close();
  });
});

it("stops via the app's Stop button", async () => {
  await withEnv({}, async () => {
    const helper = new ProcessUiHelper(process.execPath, [helperPath]);
    const session = await makeAdapter(helper).openSession(options());
    const events = session.events[Symbol.asyncIterator]();
    await send(session, "Long job");
    await new Promise((r) => setTimeout(r, 300));
    await session.interrupt();
    const seen = await untilEnd(events);
    expect(lastTurnEnd(seen).type).toBe("turn.interrupted");
    await session.close();
  });
});

it("reports a missing label with a clear error", async () => {
  await withEnv({ FREECODE_UI_MISSING_LABEL: "1" }, async () => {
    const helper = new ProcessUiHelper(process.execPath, [helperPath]);
    const session = await makeAdapter(helper).openSession(options());
    const events = session.events[Symbol.asyncIterator]();
    await send(session, "Hello");
    const seen = await untilEnd(events);
    expect(turnError(seen)?.message).toContain("missing label");
    await session.close();
  });
});

it("reports a usage limit without retrying", async () => {
  await withEnv({ FREECODE_UI_STATE: "limit" }, async () => {
    const helper = new ProcessUiHelper(process.execPath, [helperPath]);
    const session = await makeAdapter(helper).openSession(options());
    const events = session.events[Symbol.asyncIterator]();
    await send(session, "Hello");
    const seen = await untilEnd(events);
    expect(turnError(seen)?.code).toBe("freecode_limit");
    expect(turnError(seen)?.message).toContain("soft state");
    await session.close();
  });
});

it("reports a sign-in page", async () => {
  await withEnv({ FREECODE_UI_STATE: "signin" }, async () => {
    const helper = new ProcessUiHelper(process.execPath, [helperPath]);
    const session = await makeAdapter(helper).openSession(options());
    const events = session.events[Symbol.asyncIterator]();
    await send(session, "Hello");
    const seen = await untilEnd(events);
    expect(turnError(seen)?.code).toBe("freecode_signin");
    await session.close();
  });
});

it("reports the app being open without the accessibility switch", async () => {
  await withEnv({ FREECODE_UI_ACCESSIBLE: "0" }, async () => {
    const helper = new ProcessUiHelper(process.execPath, [helperPath]);
    const session = await makeAdapter(helper).openSession(options());
    const events = session.events[Symbol.asyncIterator]();
    await send(session, "Hello");
    const seen = await untilEnd(events);
    expect(turnError(seen)?.message).toContain("Close freecode once");
    await session.close();
  });
});

it("follows up in the same chat", async () => {
  await withEnv({}, async () => {
    const helper = new ProcessUiHelper(process.execPath, [helperPath]);
    const session = await makeAdapter(helper).openSession(options());
    const events = session.events[Symbol.asyncIterator]();
    await send(session, "First");
    await untilEnd(events);
    await send(session, "Second");
    const seen = await untilEnd(events);
    expect(lastTurnEnd(seen).type).toBe("turn.completed");
    const last = (await helper.ask({ cmd: "lastTyped" })) as { text?: string };
    expect(last.text).not.toContain("CodeDen job:");
    await session.close();
  });
});

it("handles two sessions at once, each with its own chat", async () => {
  await withEnv({}, async () => {
    const helper = new ProcessUiHelper(process.execPath, [helperPath]);
    const first = await makeAdapter(helper).openSession(options({ sessionId: "p1" }));
    const second = await makeAdapter(helper).openSession(options({ sessionId: "p2" }));
    const e1 = first.events[Symbol.asyncIterator]();
    const e2 = second.events[Symbol.asyncIterator]();
    await send(first, "Job A");
    await send(second, "Job B");
    const [r1, r2] = await Promise.all([untilEnd(e1), untilEnd(e2)]);
    expect(lastTurnEnd(r1).type).toBe("turn.completed");
    expect(lastTurnEnd(r2).type).toBe("turn.completed");
    const count = (await helper.ask({ cmd: "chatCount" })) as { count?: number };
    expect(count.count).toBe(2);
    await Promise.all([first.close(), second.close()]);
  });
});
