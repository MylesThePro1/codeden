import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AgentEvent, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FreecodeAdapter } from "../src/freecode/adapter";
import { type FreecodeAppOptions, launchMinimized } from "../src/freecode/app";
import { installFreecodeSkill } from "../src/freecode/skill";

const run = promisify(execFile);
let home: string;
let helper: string;
const input = (text: string) => ({ text, attachments: [] });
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
const adapter = (timings = {}, app: FreecodeAppOptions = { path: null, lock: null }) =>
  new FreecodeAdapter({ home, app, timings: { pollMs: 20, ...timings }, watchMs: 20 });

/** The agent in the freecode app: it only ever runs the skill's helper. */
async function agent(...args: string[]): Promise<string> {
  const env = {
    ...process.env,
    CODEDEN_FREECODE_DIR: join(home, "codeden"),
    CODEDEN_FREECODE_WAIT_MS: "3000",
  };
  return (await run(process.execPath, [helper, ...args], { env })).stdout;
}
const idOf = (shown: string) => /^MESSAGE (\S+)/.exec(shown)?.[1] ?? "";

async function untilEnd(events: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = [];
  for (;;) {
    const { value, done } = await events.next();
    if (done) return seen;
    seen.push(value);
    if (/^turn\.(completed|failed|interrupted)$/.test(value.type)) return seen;
  }
}
const texts = (events: AgentEvent[]) =>
  events.flatMap((e) =>
    e.type === "item.completed" && e.item.kind === "assistant_message" ? [e.item.text] : [],
  );

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "freecode-"));
  helper = await installFreecodeSkill(home);
});
afterEach(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));

it("shows updates and the answer in the chat, and gives the next message the history", async () => {
  const session = await adapter().openSession(options({ ownBranch: "work" }));
  const events = session.events[Symbol.asyncIterator]();
  const waiting = agent("wait", "helium");
  await session.send(input("Fix the title"));
  const shown = await waiting;
  expect(shown).toContain("Fix the title");
  expect(shown).toContain(`Folder: ${home}\nBranch: work`);
  const id = idOf(shown);
  await agent("say", id, "Looking.");
  const report = join(home, "report.md");
  await writeFile(report, 'Fixed "it".\n\n- one\n');
  await agent("done", id, "--file", report);
  const seen = await untilEnd(events);
  expect(texts(seen)).toEqual(["Looking.", 'Fixed "it".\n\n- one']);
  expect(seen.at(-1)?.type).toBe("turn.completed");
  await session.close();

  const later = await adapter().openSession(options({ resumeToken: session.resumeToken() ?? "" }));
  const laterEvents = later.events[Symbol.asyncIterator]();
  await later.send(input("Now test it"));
  const second = await agent("wait", "helium");
  expect(second).toContain("[user]\nFix the title");
  expect(second).toContain("[freecode]\nLooking.");
  await agent("done", idOf(second), "Tested.");
  expect(texts(await untilEnd(laterEvents))).toEqual(["Tested."]);
  await later.close();
});

it("stops the agent when the user stops the turn", async () => {
  const session = await adapter().openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("Long job"));
  const id = idOf(await agent("wait", "helium"));
  await session.interrupt();
  expect((await untilEnd(events)).at(-1)?.type).toBe("turn.interrupted");
  expect(await agent("say", id, "Still going")).toContain("STOPPED");
  expect(await readdir(join(home, "codeden", "jobs"))).toEqual([]);
  await session.close();
});

it("says how to start freecode when nobody listens, then gives up", async () => {
  const session = await adapter({ claimMs: 100 }).openSession(options());
  await session.send(input("Hello?"));
  const seen = await untilEnd(session.events[Symbol.asyncIterator]());
  const notice = seen.find((e) => e.type === "item.completed" && e.item.kind === "notice");
  expect(JSON.stringify(notice)).toContain("listen to CodeDen as helium");
  expect(seen.at(-1)).toMatchObject({
    type: "turn.failed",
    error: { code: "freecode_not_listening", kind: "setup" },
  });
  await session.close();
});

it("reports a failure and a chat that went quiet", async () => {
  const session = await adapter({ silenceMs: 1500 }).openSession(options());
  const events = session.events[Symbol.asyncIterator]();
  await session.send(input("One"));
  await agent("failed", idOf(await agent("wait", "helium")), "No access");
  expect((await untilEnd(events)).at(-1)).toMatchObject({ error: { message: "No access" } });
  await session.send(input("Two"));
  await agent("wait", "helium");
  expect((await untilEnd(events)).at(-1)).toMatchObject({ error: { code: "freecode_quiet" } });
  await session.close();
});

it("never gives one message to two listeners, or a message to another model", async () => {
  const a = await adapter().openSession(options());
  const b = await adapter().openSession(options({ sessionId: "s2", model: "ember" }));
  await a.send(input("for helium"));
  await b.send(input("for ember"));
  const [one, two] = await Promise.all([agent("wait", "helium"), agent("wait", "ember")]);
  expect(one).toContain("for helium");
  expect(two).toContain("for ember");
  await Promise.all([a.close(), b.close()]);
});

it("queues a second chat behind a long job and hands each message out once", async () => {
  const provider = adapter({ claimMs: 100 });
  const a = await provider.openSession(options());
  const b = await provider.openSession(options({ sessionId: "s2" }));
  await a.send(input("first"));
  const first = await agent("wait", "helium");
  await b.send(input("second"));
  await new Promise((r) => setTimeout(r, 400));
  await agent("done", idOf(first), "ok");
  const second = await agent("wait", "helium");
  expect(second).toContain("second");
  await agent("done", idOf(second), "ok too");
  expect(texts(await untilEnd(b.events[Symbol.asyncIterator]()))).toEqual(["ok too"]);
  await Promise.all([a.close(), b.close()]);
});

it("hands a job on when the app closes under it, and opens the app once", async () => {
  const lock = join(home, "lockfile");
  await writeFile(lock, "");
  const launched: string[] = [];
  const app = { path: process.execPath, lock, launch: (path: string) => void launched.push(path) };
  const provider = adapter({}, app);
  const session = await provider.openSession(options());
  await session.send(input("Long job"));
  const first = idOf(await agent("wait", "helium"));
  await provider.refreshModels();
  const ready = () => provider.models().some((m) => m.id === "helium" && !m.unavailable);
  expect(ready()).toBe(true);

  await rm(lock);
  await provider.refreshModels();
  expect(ready()).toBe(false);
  await vi.waitFor(() => expect(launched).toEqual([process.execPath]));

  await writeFile(lock, "");
  const again = await agent("wait", "helium");
  expect(idOf(again)).toBe(first);
  await agent("done", first, "Finished");
  expect(texts(await untilEnd(session.events[Symbol.asyncIterator]()))).toEqual(["Finished"]);
  expect(launched).toHaveLength(1);
  await session.close();
});

it.runIf(process.platform === "win32")(
  "really starts an app whose path has spaces",
  async () => {
    const dir = join(home, "my apps");
    await mkdir(dir);
    const app = join(dir, "app.cmd");
    await writeFile(app, '@echo started> "%~dp0started.txt"\r\n@exit\r\n');
    launchMinimized(app);
    await vi.waitFor(
      async () => expect(await readFile(join(dir, "started.txt"), "utf8")).toContain("started"),
      { timeout: 10_000, interval: 100 },
    );
  },
  15_000,
);

it("offers a model only while freecode listens for it", async () => {
  const provider = adapter();
  const usable = () =>
    provider
      .models()
      .filter((m) => !m.unavailable)
      .map((m) => m.id);
  await provider.refreshModels();
  expect(usable()).toEqual([]);
  const changed = new Promise<void>((resolve) => provider.onModelsChanged(resolve));
  const listening = agent("wait", "deepseek");
  await changed;
  expect(usable()).toEqual(["deepseek"]);
  expect(await listening).toContain("NO MESSAGE YET");
});

it("installs the skill only when the app is there", async () => {
  const elsewhere = join(home, "other");
  const missing = new FreecodeAdapter({ home: elsewhere, app: { path: join(home, "none.exe") } });
  expect((await missing.detect()).installed).toBe(false);
  await expect(readdir(elsewhere)).rejects.toThrow();
  const present = await new FreecodeAdapter({
    home: elsewhere,
    app: { path: process.execPath },
  }).detect();
  expect(present).toMatchObject({ installed: true, issues: [] });
  const skill = join(elsewhere, "skills", "codeden-chat", "SKILL.md");
  expect(await readFile(skill, "utf8")).toContain("name: codeden-chat");
});

it("lets two chats of one model work side by side, each keeping its own message", async () => {
  const one = await adapter().openSession(options({ sessionId: "p1" }));
  const two = await adapter().openSession(options({ sessionId: "p2" }));
  await one.send(input("First job"));
  const a = await agent("wait", "helium", "a");
  await two.send(input("Second job"));
  const b = await agent("wait", "helium", "b");
  expect(a).toContain("First job");
  expect(b).toContain("Second job");
  // Asking again shows a chat its own unfinished message, never the other's.
  expect(idOf(await agent("wait", "helium", "a"))).toBe(idOf(a));
  expect(idOf(await agent("wait", "helium", "b"))).toBe(idOf(b));
  await one.close();
  await two.close();
}, 20_000);
