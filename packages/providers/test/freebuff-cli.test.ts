import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { FreebuffAdapter } from "../src/freebuff/adapter";
import { FREEBUFF_CLI_TIMINGS } from "../src/freebuff/cli";
import { adsOn } from "../src/freebuff/screen";
import { Pacer } from "../src/util/pacer";
import type { PtyModule } from "../src/util/pty";

let home: string;
let sessions: ProviderSession[];
/** Every start of the fake CLI: its arguments and what was typed. */
let runs: { args: string[]; typed: string; at: number; killed: boolean; exit(): void }[];
let screen: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "freebuff-cli-"));
  sessions = [];
  runs = [];
  screen = "╭──╮\n│ Enter a coding task or / for commands │\n";
});
afterEach(async () => {
  for (const s of sessions) await s.close();
  rmSync(home, { recursive: true, force: true });
});

const pty: PtyModule = {
  spawn(_file, args) {
    const exits: ((e: { exitCode: number }) => void)[] = [];
    const run = {
      args,
      typed: "",
      at: Date.now(),
      killed: false,
      exit: () => {
        for (const f of exits) f({ exitCode: 1 });
      },
    };
    runs.push(run);
    return {
      onData: (listener) => setTimeout(() => listener(screen), 1),
      onExit: (listener) => exits.push(listener),
      write: (data) => {
        run.typed += data;
      },
      kill: () => {
        run.killed = true;
      },
    };
  },
};

function adapter(
  pace: { minMs: number; maxMs: number } = { minMs: 0, maxMs: 0 },
  timings = {},
  cliTimings = {},
) {
  return new FreebuffAdapter({
    app: null,
    root: home,
    pty: () => pty,
    cli: { exe: "freebuff", home },
    cliTimings: {
      ...FREEBUFF_CLI_TIMINGS,
      readyMs: 300,
      settleMs: 5,
      menuMs: 300,
      pressMs: 5,
      closeMs: 60,
      ...cliTimings,
    },
    timings: { pollMs: 10, cliSendMs: 300, ...timings },
    pace,
  });
}
async function open(from = adapter(), extra: Partial<SessionOptions> = {}) {
  const session = await from.openSession({
    sessionId: "s1",
    role: "agent",
    cwd: home,
    autonomy: "full",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
    env: { CODEDEN_AUTOMATIC_SEND: "1" },
    ...extra,
  });
  sessions.push(session);
  const events: AgentEvent[] = [];
  void (async () => {
    for await (const event of session.events) events.push(event);
  })();
  const items = () => events.flatMap((e) => (e.type === "item.completed" ? [e.item] : []));
  return {
    session,
    said: () => items().flatMap((i) => (i.kind === "assistant_message" ? [i.text] : [])),
    notices: () => items().flatMap((i) => (i.kind === "notice" ? [i.message] : [])),
    tools: () => items().filter((i) => i.kind === "tool_call"),
    end: () => events.find((e) => /^turn\.(completed|failed|interrupted)$/.test(e.type)),
  };
}
/** Freebuff's own record of the chat, as its CLI writes it. */
function record(sent: string, blocks: unknown[], isComplete: boolean, chat = "chat-1") {
  const dir = join(home, "projects", "p1", "chats", chat);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "chat-messages.json"),
    JSON.stringify([
      { variant: "user", content: sent },
      { variant: "ai", content: "", blocks, ...(isComplete ? { isComplete } : {}) },
    ]),
  );
}
const typed = async (n = 0) => {
  await vi.waitFor(() => expect(runs[n]?.typed.endsWith("\r")).toBe(true));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the bracketed paste around the message
  return /\x1b\[200~([\s\S]*)\x1b\[201~\r$/.exec(runs[n]?.typed ?? "")?.[1] ?? "";
};
const text = (content: string) => ({ type: "text", textType: "text", content });

it("types the message into Freebuff's CLI and shows the work, the answer and the ad", async () => {
  screen += "╭──╮\n│Run open models Ad│\n│Endpoints in minutes.│\n╰──╯\n";
  const s = await open();
  await s.session.send({ text: "Fix it\nplease", attachments: [] });
  const sent = await typed();
  expect(sent).toMatch(/^\[CodeDen task \w{8}\]\n\nFix it\nplease$/);
  const read = {
    type: "tool",
    toolCallId: "t1",
    toolName: "read_files",
    input: { paths: ["a.txt"] },
    output: "blue otter",
  };
  record(sent, [read, text("Done.")], false);
  await vi.waitFor(() => expect(s.tools()).toHaveLength(1));
  expect(s.said()).toEqual([]);
  record(sent, [read, text("Done, really.")], true);
  await vi.waitFor(() => expect(s.end()?.type).toBe("turn.completed"));
  expect(s.said()).toEqual(["Done, really."]);
  expect(s.notices()).toEqual(["Ad from Freebuff: Run open models · Endpoints in minutes."]);
  expect(s.session.resumeToken?.()).toBe("cli:chat-1");
  expect(runs[0]?.killed).toBe(true);
});

it("finds a long message Freebuff filed as a text attachment", async () => {
  const s = await open();
  await s.session.send({ text: "A long task", attachments: [] });
  const sent = await typed();
  const dir = join(home, "projects", "p1", "chats", "chat-1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "chat-messages.json"),
    JSON.stringify([
      { variant: "user", content: "", textAttachments: [{ content: sent }] },
      { variant: "ai", content: "", blocks: [text("Done.")], isComplete: true },
    ]),
  );
  await vi.waitFor(() => expect(s.end()?.type).toBe("turn.completed"));
  expect(s.said()).toEqual(["Done."]);
});

it("finds the message in a chat folder whose directory stopped being touched", async () => {
  // The CLI keeps writing into the chat a `--continue` run reopened, whose folder was created
  // turns ago: only the file inside says the chat is new, not the folder's own timestamp.
  const s = await open();
  await s.session.send({ text: "hello", attachments: [] });
  const sent = await typed();
  record(sent, [text("Done.")], true, "chat-old");
  const dir = join(home, "projects", "p1", "chats", "chat-old");
  const stale = new Date(Date.now() - 60_000);
  utimesSync(dir, stale, stale);
  await vi.waitFor(() => expect(s.end()?.type).toBe("turn.completed"));
  expect(s.said()).toEqual(["Done."]);
  expect(s.session.resumeToken?.()).toBe("cli:chat-old");
});

it("takes the message again when the first run didn't start a chat", async () => {
  // Freebuff showed its ready prompt and CodeDen typed into it, but the app never took the
  // message (its chat never appears): the turn ends as freebuff_quiet once, then CodeDen
  // tries again in a fresh CLI run, and the turn completes when the chat shows the message.
  const s = await open(adapter(undefined, { cliSendMs: 100 }));
  await s.session.send({ text: "hello", attachments: [] });
  await typed(0);
  await vi.waitFor(() => expect(runs).toHaveLength(2));
  record(await typed(1), [text("Done.")], true);
  await vi.waitFor(() => expect(s.end()?.type).toBe("turn.completed"));
  expect(s.said()).toEqual(["Done."]);
  expect(s.notices()).toContain("Freebuff didn't take the message. Trying again (1 of 2 retries).");
});

it("gives up after a bounded number of tries when Freebuff never takes the message", async () => {
  const s = await open(adapter(undefined, { cliSendMs: 100 }));
  await s.session.send({ text: "hello", attachments: [] });
  await typed(0);
  await typed(1);
  await typed(2);
  await vi.waitFor(() =>
    expect(s.end()).toMatchObject({ type: "turn.failed", error: { code: "freebuff_quiet" } }),
  );
  expect(runs).toHaveLength(3);
});

it("reports the CLI's version from where its installer records it", async () => {
  writeFileSync(join(home, "freebuff-metadata.json"), JSON.stringify({ version: "1.2.3" }));
  await expect(adapter().detect()).resolves.toMatchObject({ installed: true, version: "1.2.3" });
  writeFileSync(join(home, "freebuff-metadata.json"), JSON.stringify({ version: "" }));
  await expect(adapter().detect()).resolves.toMatchObject({ version: null });
});

it("continues its own CLI chat, and never the desktop app's", async () => {
  const own = await open(adapter(), { resumeToken: "cli:chat-9" });
  await own.session.send({ text: "more", attachments: [] });
  await typed();
  expect(runs[0]?.args.slice(-2)).toEqual(["--continue", "chat-9"]);
  const other = await open(adapter(), { resumeToken: "desktop-thread" });
  await other.session.send({ text: "more", attachments: [] });
  await typed(1);
  expect(runs[1]?.args).not.toContain("--continue");
});

it("only sends by itself when the user turned that on", async () => {
  const s = await open(adapter(), { env: {} });
  await s.session.send({ text: "hello", attachments: [] });
  await vi.waitFor(() => expect(s.said()[0]).toContain("Open Freebuff"));
  expect(runs).toEqual([]);
});

it("rests between messages across chats", async () => {
  const shared = adapter({ minMs: 200, maxMs: 200 });
  const [a, b] = [await open(shared), await open(shared)];
  await a.session.send({ text: "one", attachments: [] });
  await b.session.send({ text: "two", attachments: [] });
  await vi.waitFor(() => expect(runs).toHaveLength(2));
  expect((runs[1]?.at ?? 0) - (runs[0]?.at ?? 0)).toBeGreaterThanOrEqual(190);
  expect(b.notices()[0]).toContain("Freebuff rests between messages");
});

it("stops while resting without sending anything", async () => {
  const shared = adapter({ minMs: 60_000, maxMs: 60_000 });
  const [a, b] = [await open(shared), await open(shared)];
  await a.session.send({ text: "one", attachments: [] });
  await b.session.send({ text: "two", attachments: [] });
  await b.session.interrupt();
  await vi.waitFor(() => expect(b.end()?.type).toBe("turn.interrupted"));
  expect(runs).toHaveLength(1);
});

it.each([
  ["it never gets ready", "Please log in to continue", () => {}, "Please log in"],
  ["it closes early", null, () => runs[0]?.exit(), "didn't take the message"],
])("says what Freebuff shows when %s", async (_name, shows, then, expected) => {
  if (shows) screen = shows;
  const s = await open(adapter(undefined, { cliSendMs: 100 }));
  await s.session.send({ text: "hello", attachments: [] });
  if (!shows) await typed();
  then();
  await vi.waitFor(() =>
    expect(s.end()).toMatchObject({
      type: "turn.failed",
      error: { message: expect.stringContaining(expected) },
    }),
  );
});

it("reads ads with their label next to or apart from the title", () => {
  expect(adsOn("One  offerAd\n\nOne offerAd")).toEqual(["One offer"]);
  expect(adsOn("│reduce your bill by 90%Ad│\n│Lower costs│\n╰─╯\n│Read a README│")).toEqual([
    "reduce your bill by 90% · Lower costs",
  ]);
});

it("counts the rest from the end of the last turn", async () => {
  const pacer = new Pacer({ minMs: 100, maxMs: 100 });
  const signal = new AbortController().signal;
  await pacer.take(signal);
  await new Promise((r) => setTimeout(r, 60));
  pacer.rest();
  const from = Date.now();
  await pacer.take(signal);
  expect(Date.now() - from).toBeGreaterThanOrEqual(95);
});
