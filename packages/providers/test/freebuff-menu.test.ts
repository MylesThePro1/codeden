import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { FreebuffAdapter } from "../src/freebuff/adapter";
import { FREEBUFF_CLI_TIMINGS, FreebuffCli } from "../src/freebuff/cli";
import { costDescription, modelIdForName, parseMenuScreen } from "../src/freebuff/menu";
import type { PtyModule } from "../src/util/pty";

const COMPOSER = [
  "╭──────────────────────────────────────────╮",
  "│ Enter a coding task or / for commands    │",
  "╰──────────────────────────────────────────╯",
].join("\n");

/** One model row as its card draws: the focused row carries the arrow. */
function card(name: string, chips: string[], selected: boolean): string[] {
  return [
    "╭──────╮",
    selected ? `│ › ${name}` : `│   ${name}`,
    chips.length > 0 ? `│        ${chips.join(" · ")}` : "",
    "╰──────╯",
  ];
}

let home: string;
let sessions: ProviderSession[];
let runs: { args: string[]; typed: string; killed: boolean }[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "freebuff-menu-"));
  sessions = [];
  runs = [];
});

afterEach(async () => {
  for (const s of sessions) await s.close();
  rmSync(home, { recursive: true, force: true });
});

/**
 * A CLI screen that answers the menu keys the way Freebuff's picker draws: /model opens it,
 * an arrow paints the row it landed on, Enter commits it and gives the composer back.
 */
class FreebuffScreen {
  private listeners: ((data: string) => void)[] = [];
  private rows: { name: string; chips: string[] }[];
  private focus: number;
  /** How far down the list scrolling has painted rows. */
  private revealed: number;
  private picked: string | undefined;
  /** Whole-frame repaints, like the picker's first draw. Off: only new rows scroll in. */
  full: boolean;

  constructor(rows: { name: string; chips: string[] }[], focus = 0, full = true) {
    this.rows = rows;
    this.focus = focus;
    this.full = full;
    this.revealed = focus;
  }

  get pick(): string | undefined {
    return this.picked;
  }

  /** Put extra screen text in front of whoever watches the terminal. */
  announce(...lines: string[]): void {
    this.emit(lines.join("\n"));
  }

  module(): PtyModule {
    return {
      spawn: (_file, args) => {
        const exits: ((e: { exitCode: number }) => void)[] = [];
        const run = {
          args,
          typed: "",
          killed: false,
          exit: () => {
            for (const f of exits) f({ exitCode: 1 });
          },
        };
        runs.push(run);
        setTimeout(() => this.emit(COMPOSER), 1);
        return {
          onData: (listener) => this.listeners.push(listener),
          onExit: (listener) => exits.push(listener),
          write: (data) => {
            run.typed += data;
            if (data.includes("/model")) this.emit(this.menuFrame());
            else if (data === "\x1b[B") {
              this.focus = (this.focus + 1) % (this.rows.length + 1);
              this.emit(this.stepFrame());
            } else if (data === "\r" && this.focus < this.rows.length) {
              const row = this.rows[this.focus];
              if (row) this.picked = row.name;
              this.emit(COMPOSER);
            }
          },
          kill: () => {
            run.killed = true;
          },
        };
      },
    };
  }

  private emit(text: string): void {
    if (!text) return;
    for (const listener of this.listeners) listener(`\n${text}`);
  }

  private menuFrame(): string {
    const out = ["↑↓ choose model · Enter select · Esc cancel"];
    out.push("FREE PLAN · 18:00/20:00 hours daily · resets in 5h");
    this.rows.forEach((row, i) => {
      if (this.full || i <= this.revealed) out.push(...card(row.name, row.chips, i === this.focus));
    });
    out.push("↑  Show fewer");
    return out.join("\n");
  }

  /** One arrow press paints only what changed: the row it landed on, once it scrolls in. */
  private stepFrame(): string {
    if (this.full || this.focus === this.rows.length || this.focus <= this.revealed) {
      return "";
    }
    const row = this.rows[this.focus];
    if (!row) return "";
    this.revealed = this.focus;
    return card(row.name, row.chips, true).join("\n");
  }
}

function cliTimings(over: Partial<typeof FREEBUFF_CLI_TIMINGS> = {}) {
  return {
    ...FREEBUFF_CLI_TIMINGS,
    readyMs: 300,
    settleMs: 5,
    menuMs: 300,
    pressMs: 5,
    closeMs: 60,
    ...over,
  };
}

function stopped(): AbortSignal {
  return new AbortController().signal;
}

const rows = [
  { name: "GPT-6 Sol", chips: ["2x", "Recommended"] },
  { name: "GLM 5.3", chips: ["Free"] },
  { name: "DeepSeek V4.1 Flash", chips: [] },
  { name: "GPT-6 Sol Pro", chips: ["3x", "Paid plan"] },
];

it("reads the menu's rows, their hour cost and the focused row", () => {
  const menu = parseMenuScreen(
    [
      "↑↓ choose model · Enter select · Esc cancel",
      "FREE PLAN · 18:00/20:00 hours daily · resets in 5h",
      "POWERFUL",
      ...card("GPT-6 Sol", ["2x", "Recommended"], true),
      "UNLIMITED",
      ...card("GLM 5.3", ["Free"], false),
      ...card("DeepSeek V4.1 Flash", [], false),
      "↑  Show fewer",
    ].join("\n"),
  );
  expect(menu.open).toBe(true);
  expect(menu.toggle).toBe(true);
  expect(menu.balance).toContain("18:00/20:00 hours daily");
  expect(menu.models).toEqual([
    { name: "GPT-6 Sol", cost: "2x", chips: [], selected: true },
    { name: "GLM 5.3", cost: "Free", chips: [], selected: false },
    { name: "DeepSeek V4.1 Flash", cost: undefined, chips: [], selected: false },
  ]);
});

it("keeps the quota and window chips, drops ads, the message box and a pending question", () => {
  const menu = parseMenuScreen(
    [
      "╭──╮",
      "│Run open models Ad│",
      "│Endpoints in minutes.│",
      "╰──╯",
      "↑↓ choose model · Enter select · Esc cancel",
      ...card("MiMo 2.6 Pro", ["1x", "Premium: 1 of 8 used", "9am ET-5pm PT every day"], false),
      ...card("Enter a coding task or / for commands", [], false),
      ...card("GPT-6 Sol Pro", ["3x"], false),
      "│    Not enough hours — needs 4 hours, 1 hour left. Enter opens plans.│",
    ].join("\n"),
  );
  expect(menu.models.map((m) => m.name)).toEqual(["MiMo 2.6 Pro", "GPT-6 Sol Pro"]);
  expect(menu.models[0]).toMatchObject({
    cost: "1x",
    chips: ["Premium: 1 of 8 used", "9am ET-5pm PT every day"],
  });
});

it("reads compact rows and a reasoning suffix out of the name", () => {
  const menu = parseMenuScreen(
    [
      "↑↓ choose model · Enter select · Esc cancel",
      ...card("GPT-6 Luna Pro • Balanced", ["1x"], false),
    ].join("\n"),
  );
  expect(menu.models[0]).toMatchObject({ name: "GPT-6 Luna Pro", cost: "1x" });
});

it("updates a row's chips when the menu repaints it, and keeps its order", () => {
  const menu = parseMenuScreen(
    [
      "↑↓ choose model · Enter select · Esc cancel",
      ...card("GLM 5.3", ["Free"], true),
      ...card("GLM 5.3", ["1x from 22:00"], false),
    ].join("\n"),
  );
  expect(menu.models).toEqual([
    { name: "GLM 5.3", cost: "Free", chips: ["1x from 22:00"], selected: true },
  ]);
});

it("slugs names into model ids and describes the cost", () => {
  expect(modelIdForName("GPT-6 Sol")).toBe("gpt-6-sol");
  expect(modelIdForName("DeepSeek V4.1 Flash 12/14")).toBe("deepseek-v4-1-flash-12-14");
  expect(
    costDescription({ name: "x", cost: "2x", chips: ["1 of 4 starts"], selected: false }),
  ).toBe("2x hours per hour · 1 of 4 starts");
  expect(costDescription({ name: "x", cost: "Free", chips: [], selected: false })).toBe(
    "Unlimited",
  );
  expect(
    costDescription({ name: "x", cost: undefined, chips: [], selected: false }),
  ).toBeUndefined();
});

it("picks a model through the menu with the same keys a person presses", async () => {
  const screen = new FreebuffScreen(rows, 0);
  const cli = new FreebuffCli(screen.module(), "freebuff", home, undefined, cliTimings());
  expect(await cli.chooseModel("glm-5-3", stopped())).toMatchObject({ ok: true });
  expect(screen.pick).toBe("GLM 5.3");
  expect(runs[0]?.typed.startsWith("/model\r\x1b[B\r")).toBe(true);
  cli.stop();
});

it("picks the row the menu already holds without moving", async () => {
  const screen = new FreebuffScreen(rows, 0);
  const cli = new FreebuffCli(screen.module(), "freebuff", home, undefined, cliTimings());
  expect(await cli.chooseModel("gpt-6-sol", stopped())).toMatchObject({ ok: true });
  expect(runs[0]?.typed.startsWith("/model\r\r")).toBe(true);
  cli.stop();
});

it("walks the whole menu, reading rows only as scrolling paints them", async () => {
  const screen = new FreebuffScreen(rows, 0, false);
  const cli = new FreebuffCli(screen.module(), "freebuff", home, undefined, cliTimings());
  expect((await cli.readMenu(stopped()))?.map((m) => m.name)).toEqual(rows.map((r) => r.name));
  cli.stop();
});

it("says when the chosen model is not on the menu, and what is", async () => {
  const screen = new FreebuffScreen(rows, 0);
  const cli = new FreebuffCli(screen.module(), "freebuff", home, undefined, cliTimings());
  const done = await cli.chooseModel("kimi-k9", stopped());
  expect(done.ok).toBe(false);
  if (!done.ok) {
    expect(done.reason).toBe("unreachable");
    expect(done.menu.models.map((m) => m.name)).toEqual(rows.map((r) => r.name));
  }
  cli.stop();
});

it("says when the menu never opened", async () => {
  const listeners: ((data: string) => void)[] = [];
  const emit = (text: string) => {
    for (const listener of listeners) listener(text);
  };
  const module: PtyModule = {
    spawn: (_file, args) => {
      const exits: ((e: { exitCode: number }) => void)[] = [];
      const run = {
        args,
        typed: "",
        killed: false,
        exit: () => {
          for (const f of exits) f({ exitCode: 1 });
        },
      };
      runs.push(run);
      setTimeout(() => emit(COMPOSER), 1);
      return {
        onData: (listener) => listeners.push(listener),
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
  const cli = new FreebuffCli(module, "freebuff", home, undefined, cliTimings({ menuMs: 60 }));
  expect(await cli.readMenu(stopped())).toBeNull();
  expect(await cli.chooseModel("glm-5-3", stopped())).toMatchObject({
    ok: false,
    reason: "unopened",
  });
  cli.stop();
});

function adapter(screen: FreebuffScreen) {
  return new FreebuffAdapter({
    app: null,
    root: home,
    pty: () => screen.module(),
    cli: { exe: "freebuff", home },
    cliTimings: cliTimings(),
    timings: { pollMs: 10, cliSendMs: 300 },
  });
}

it("lists the menu's models next to freebuff once a read finished", async () => {
  const a = adapter(new FreebuffScreen(rows, 1));
  expect(a.models().map((m) => m.id)).toEqual(["freebuff"]);
  expect(a.modelsChecked()).toBe(false);
  await a.refreshModels();
  expect(a.models()).toMatchObject([
    { id: "freebuff", label: "Freebuff", isDefault: true },
    { id: "gpt-6-sol", label: "GPT-6 Sol", description: "2x hours per hour" },
    { id: "glm-5-3", label: "GLM 5.3", description: "Unlimited" },
    { id: "deepseek-v4-1-flash", label: "DeepSeek V4.1 Flash", description: undefined },
    { id: "gpt-6-sol-pro", label: "GPT-6 Sol Pro", description: "3x hours per hour · Paid plan" },
  ]);
  expect(a.modelsChecked()).toBe(true);
});

it("keeps the fallback list when there is nothing to read with", async () => {
  const a = new FreebuffAdapter({ app: null, root: home, cli: { exe: "freebuff", home } });
  await a.refreshModels();
  expect(a.models()).toHaveLength(1);
  expect(a.modelsChecked()).toBe(false);
});

it("sends through the menu before the message when a model was chosen", async () => {
  const screen = new FreebuffScreen(rows, 0);
  const s = await open(adapter(screen), { model: "glm-5-3" });
  await s.session.send({ text: "Fix the test", attachments: [] });
  await typed(0);
  expect(screen.pick).toBe("GLM 5.3");
  expect(runs[0]?.typed.startsWith("/model\r\x1b[B\r\x1b[200~")).toBe(true);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the bracketed paste around the message
  const sent = /\x1b\[200~([\s\S]*)\x1b\[201~\r$/.exec(runs[0]?.typed ?? "")?.[1] ?? "";
  record(sent, [text("Done.")], true);
  await vi.waitFor(() => expect(s.end()?.type).toBe("turn.completed"));
  expect(s.said()).toEqual(["Done."]);
});

it("leaves the menu alone when the model is freebuff, and reports the model it had selected", async () => {
  const screen = new FreebuffScreen(rows, 1);
  const a = adapter(screen);
  await a.refreshModels();
  expect(a.selectedModel()).toBe("glm-5-3");
  const s = await open(a, { model: "freebuff" });
  await s.session.send({ text: "hello", attachments: [] });
  const sent = await typed(1);
  expect(runs[1]?.typed.startsWith("\x1b[200~")).toBe(true);
  expect(s.all()).toContainEqual(
    expect.objectContaining({ type: "session.updated", model: "glm-5-3" }),
  );
  record(sent, [text("Done.")], true);
  await vi.waitFor(() => expect(s.end()?.type).toBe("turn.completed"));
});

it("fails the turn clearly when the model has no hours left", async () => {
  const screen = new FreebuffScreen(rows, 0);
  const s = await open(adapter(screen), { model: "glm-5-3" });
  await s.session.send({ text: "hello", attachments: [] });
  await typed(0);
  screen.announce(
    "│ Not enough hours for GLM 5.3: an hour on it takes 2 hours. Choose another model or visit https://freebuff.com/plans. │",
  );
  await vi.waitFor(() =>
    expect(s.end()).toMatchObject({
      type: "turn.failed",
      error: { code: "freebuff_no_hours", kind: "usage_limit" },
    }),
  );
  expect(runs).toHaveLength(1);
});

it("fails the turn instead of answering Freebuff's spending question", async () => {
  const screen = new FreebuffScreen(rows, 0);
  const s = await open(adapter(screen), { model: "gpt-6-sol-pro" });
  await s.session.send({ text: "hello", attachments: [] });
  await typed(0);
  screen.announce(
    "│ GPT-6 Sol Pro takes 3 hours from your balance. This ends your current model session; your conversation is kept. │",
    "│        Esc: back to draft│",
  );
  await vi.waitFor(() =>
    expect(s.end()).toMatchObject({
      type: "turn.failed",
      error: { code: "freebuff_needs_confirmation", kind: "fatal" },
    }),
  );
  expect(runs).toHaveLength(1);
});

it("tells a hand-sent session to pick the model in Freebuff itself", async () => {
  const screen = new FreebuffScreen(rows, 0);
  const s = await open(adapter(screen), { model: "glm-5-3", env: {} });
  await s.session.send({ text: "hello", attachments: [] });
  await vi.waitFor(() => expect(s.said()[0]).toContain("Open Freebuff"));
  expect(s.notices()[0]).toContain("CodeDen can only pick a model in Freebuff's CLI");
  expect(runs).toEqual([]);
});

function text(content: string) {
  return { type: "text", textType: "text", content };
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
  await vi.waitFor(() => expect(runs[n]?.typed.includes("\x1b[201~\r")).toBe(true));
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the bracketed paste around the message
  return /\x1b\[200~([\s\S]*)\x1b\[201~\r$/.exec(runs[n]?.typed ?? "")?.[1] ?? "";
};

async function open(from: FreebuffAdapter, extra: Partial<SessionOptions> = {}) {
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
    all: () => events,
    end: () => events.find((e) => /^turn\.(completed|failed|interrupted)$/.test(e.type)),
  };
}

describe("square-cornered model rows", () => {
  const screen = [
    "↑↓ choose model · Enter select · Esc cancel",
    "┌──────────────────────────┐",
    "│ May use data for AI training │",
    "└──────────────────────────┘",
    "┌──────────────────────────┐",
    "│  DeepSeek V4.1 Flash • Balanced · Steady speed · Images│",
    "│2x│",
    "└──────────────────────────┘",
    "┌──────────────────────────┐",
    "│› DeepSeek V4.1 Flash Efficient · Cheapest · Images │",
    "│ Free │",
    "└──────────────────────────┘",
    "╭──────────────────────────╮",
    "│ Deploy a GPU          Ad │",
    "╰──────────────────────────╯",
  ].join("\n");

  it("reads the models and skips notices and ads", () => {
    const models = parseMenuScreen(screen).models;
    expect(models.map((m) => modelIdForName(m.name))).toEqual([
      "deepseek-v4-1-flash",
      "deepseek-v4-1-flash-efficient",
    ]);
    expect(models[1]?.selected).toBe(true);
  });
});
