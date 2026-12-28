import { tmpdir } from "node:os";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { expect, it } from "vitest";
import { DeepaiSession } from "../src/deepai/session";
import { POLITE_MS, type PoliteStopTarget, type PtyModule, politeStop } from "../src/util/pty";

const input = (text: string) => ({ text, attachments: [] });
const options = (extra: Partial<SessionOptions> = {}): SessionOptions => ({
  sessionId: "s1",
  role: "agent",
  cwd: tmpdir(),
  model: "deepai/luna",
  autonomy: "unrestricted",
  mcpServers: [],
  additionalDirectories: [],
  planMode: false,
  ...extra,
});

const command = { kind: "native" as const, path: "deepai-stand-in" };

/** A stand-in PTY: it records what was written into it and how it was ended. */
class FakeTerm {
  readonly writes: string[] = [];
  private data: ((data: string) => void) | undefined;
  private readonly exits: Array<(event: { exitCode: number }) => void> = [];
  killed = false;
  exited = false;

  constructor(private readonly graceful: boolean) {}

  onData(listener: (data: string) => void): unknown {
    this.data = listener;
    return this;
  }

  onExit(listener: (event: { exitCode: number }) => void): unknown {
    this.exits.push(listener);
    return this;
  }

  write(data: string): void {
    this.writes.push(data);
    // The real client answers its Ctrl+C by interrupting the agent behind it, then quitting.
    if (this.graceful && data.includes("\x03")) this.quit();
  }

  kill(): void {
    this.killed = true;
    this.quit();
  }

  /** The CLI printing a line of output. */
  print(line: string): void {
    this.data?.(`${line}\r\n`);
  }

  /** The CLI quitting. */
  quit(): void {
    if (this.exited) return;
    this.exited = true;
    for (const exit of this.exits) exit({ exitCode: 0 });
  }
}

function ptyModule(term: FakeTerm): PtyModule {
  return { spawn: () => term };
}

/** A session on a fake terminal. `graceful` decides whether its Ctrl+C makes the CLI quit. */
function session(term: FakeTerm, politeMs: number) {
  return new DeepaiSession(
    options(),
    { command, prefix: [] },
    "home",
    undefined,
    () => ptyModule(term),
    politeMs,
  );
}

async function untilEnd(events: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = [];
  for (;;) {
    const { value, done } = await events.next();
    if (done) return seen;
    seen.push(value);
    if (/^turn\.(completed|failed|interrupted)$/.test(value.type)) return seen;
  }
}

const target = (over: Partial<PoliteStopTarget> = {}): PoliteStopTarget & { writes: string[] } => {
  const writes: string[] = [];
  return {
    writes,
    write: (data) => writes.push(data),
    exited: () => writes.length > 0,
    ...over,
  };
};

it("gives the CLI three seconds to answer its Ctrl+C", () => {
  expect(POLITE_MS).toBe(3_000);
});

it("the polite stop ends the tree at once when there is no terminal to write into", async () => {
  let killed = false;
  const enough = await politeStop(
    undefined,
    () => {
      killed = true;
    },
    50,
  );
  expect(enough).toBe(false);
  expect(killed).toBe(true);
});

it("the polite stop ends the tree when a write fails, or the client will not quit", async () => {
  let killed = false;
  const kill = () => {
    killed = true;
  };
  const broken = target({
    write: () => {
      throw new Error("closed");
    },
    exited: () => false,
  });
  expect(await politeStop(broken, kill, 50)).toBe(false);
  expect(killed).toBe(true);

  killed = false;
  const stubborn = target({ exited: () => false });
  expect(await politeStop(stubborn, kill, 50)).toBe(false);
  expect(stubborn.writes).toEqual(["\x03"]);
  expect(killed).toBe(true);

  killed = false;
  const grateful = target();
  expect(await politeStop(grateful, kill, 50)).toBe(true);
  expect(grateful.writes).toEqual(["\x03"]);
  expect(killed).toBe(false);
});

it("stops a turn through its terminal: Ctrl+C, a grateful quit, no kill", async () => {
  const term = new FakeTerm(true);
  const s = session(term, 100);
  const events = s.events[Symbol.asyncIterator]();
  await s.send(input("Go"));
  await expect.poll(() => term.writes.length).toBeGreaterThan(0);
  // The message goes in over the terminal, and the terminal's own end-of-file follows it.
  expect(term.writes[0]).toBe("Go\n\x04");

  await s.interrupt();
  await untilEnd(events);
  expect(term.writes.some((w) => w.includes("\x03"))).toBe(true);
  expect(term.killed).toBe(false);
  expect(s.interruptOutcome()).toEqual({ mayBeRunning: false });
  await s.close();
});

it("ends a client that stays on past the polite window, and says the agent may still run", async () => {
  const term = new FakeTerm(false);
  const s = session(term, 100);
  const events = s.events[Symbol.asyncIterator]();
  await s.send(input("Go"));
  await expect.poll(() => term.writes.length).toBeGreaterThan(0);

  const started = Date.now();
  await s.interrupt();
  await untilEnd(events);
  expect(Date.now() - started).toBeLessThan(2000);
  expect(term.writes.some((w) => w.includes("\x03"))).toBe(true);
  expect(term.killed).toBe(true);
  expect(s.interruptOutcome()).toMatchObject({ mayBeRunning: true });
  expect(s.interruptOutcome().reason).toBeTruthy();
  await s.close();
});

it("a turn on a terminal that answers still reports the CLI's own end", async () => {
  const term = new FakeTerm(true);
  const s = session(term, 100);
  const events = s.events[Symbol.asyncIterator]();
  await s.send(input("Go"));
  await expect.poll(() => term.writes.length).toBeGreaterThan(0);
  // The CLI finishes its turn on its own before anybody stops it.
  term.print(JSON.stringify({ type: "result", status: "completed", threadId: "thread-9" }));
  term.quit();
  const seen = await untilEnd(events);
  expect(seen.at(-1)?.type).toBe("turn.completed");
  expect(s.resumeToken()).toBe("thread-9");
  await s.close();
});
