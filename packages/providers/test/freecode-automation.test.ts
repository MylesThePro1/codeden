import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FreecodeAutomation, replyCapReached } from "../src/freecode/automation";

let home: string;
const PASSWORD = "test-password";

async function writeService(url: string): Promise<void> {
  const dir = join(home, "native", "desktop", "state", "opencode");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "service.json"), JSON.stringify({ url, password: PASSWORD }));
}

/** A fake engine that records the calls and answers the routes ensureListener uses. */
function fakeEngine(automations: { name: string; status?: string; sessionID?: string }[]) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const auth = init?.headers && (init.headers as Record<string, string>).Authorization;
    if (auth !== `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}`) {
      return new Response("", { status: 401 });
    }
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "json" } });
    if (path === "/api/experimental/automation" && method === "GET")
      return json({ data: automations });
    if (path === "/api/session" && method === "POST") return json({ data: { id: "ses_test" } });
    if (path.endsWith("/model") && method === "POST") return new Response(null, { status: 204 });
    if (path === "/api/experimental/automation" && method === "POST")
      return json({ data: { id: "aut_test" } });
    if (path === "/api/session/ses_test" && method === "PATCH")
      return new Response(null, { status: 204 });
    if (path.endsWith("/permission") && method === "GET") return json({ data: [{ id: "per_1" }] });
    if (path.endsWith("/reply") && method === "POST") return new Response(null, { status: 204 });
    if (path.endsWith("/run") && method === "POST") return new Response("", { status: 200 });
    return new Response("not found", { status: 404 });
  });
  return { calls, fetchMock };
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "freecode-auto-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
});

it("does nothing when the engine is not running (no service file)", async () => {
  const { fetchMock } = fakeEngine([]);
  vi.stubGlobal("fetch", fetchMock);
  const auto = new FreecodeAutomation({ home });
  expect(await auto.ensureListener("deepseek")).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("ignores a model it cannot start", async () => {
  await writeService("http://127.0.0.1:65000");
  const { fetchMock } = fakeEngine([]);
  vi.stubGlobal("fetch", fetchMock);
  const auto = new FreecodeAutomation({ home });
  expect(await auto.ensureListener("ember")).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("creates a session and a scheduled automation when none exists", async () => {
  await writeService("http://127.0.0.1:65000");
  const { calls, fetchMock } = fakeEngine([]);
  vi.stubGlobal("fetch", fetchMock);
  const auto = new FreecodeAutomation({ home });
  expect(await auto.ensureListener("deepseek")).toBe(true);
  const created = calls.find(
    (c) => c.path === "/api/experimental/automation" && c.method === "POST",
  );
  expect(created?.body).toMatchObject({
    name: "codeden-listen-deepseek",
    sessionID: "ses_test",
    trigger: { type: "every" },
    action: { type: "prompt", to: { session: "ses_test" } },
  });
  expect(JSON.stringify(created?.body)).toContain("listen to CodeDen as deepseek");
  // It fires once immediately rather than waiting for the first interval.
  expect(calls.some((c) => c.path.endsWith("/run") && c.method === "POST")).toBe(true);
});

it("does not create a second automation when one is already active", async () => {
  await writeService("http://127.0.0.1:65000");
  const { calls, fetchMock } = fakeEngine([{ name: "codeden-listen-deepseek", status: "active" }]);
  vi.stubGlobal("fetch", fetchMock);
  const auto = new FreecodeAutomation({ home });
  expect(await auto.ensureListener("deepseek")).toBe(false);
  expect(calls.some((c) => c.method === "POST")).toBe(false);
});

it("replaces a finished automation", async () => {
  await writeService("http://127.0.0.1:65000");
  const { calls, fetchMock } = fakeEngine([{ name: "codeden-listen-deepseek", status: "done" }]);
  vi.stubGlobal("fetch", fetchMock);
  const auto = new FreecodeAutomation({ home });
  expect(await auto.ensureListener("deepseek")).toBe(true);
  expect(calls.some((c) => c.path === "/api/experimental/automation" && c.method === "POST")).toBe(
    true,
  );
});

it("gives only its own listening chat full access and answers what it already asked", async () => {
  await writeService("http://127.0.0.1:65000");
  const { calls, fetchMock } = fakeEngine([
    { name: "something-else", status: "active", sessionID: "ses_other" },
    { name: "codeden-listen-deepseek", status: "active", sessionID: "ses_test" },
  ]);
  vi.stubGlobal("fetch", fetchMock);
  expect(await new FreecodeAutomation({ home }).allowAll("deepseek")).toBe(true);
  expect(calls.filter((c) => c.method !== "GET")).toEqual([
    {
      method: "PATCH",
      path: "/api/session/ses_test",
      body: { permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    },
    {
      method: "POST",
      path: "/api/session/ses_test/permission/per_1/reply",
      body: { decision: "once" },
    },
  ]);
});

it("changes no permissions when the user started the chat", async () => {
  await writeService("http://127.0.0.1:65000");
  const { calls, fetchMock } = fakeEngine([]);
  vi.stubGlobal("fetch", fetchMock);
  expect(await new FreecodeAutomation({ home }).allowAll("deepseek")).toBe(false);
  expect(calls.every((c) => c.method === "GET")).toBe(true);
});

it("starts Gemini Helium's chat on its own model, once for checks that overlap", async () => {
  await writeService("http://127.0.0.1:65000");
  const { calls, fetchMock } = fakeEngine([]);
  vi.stubGlobal("fetch", fetchMock);
  const auto = new FreecodeAutomation({ home });
  await Promise.all([auto.ensureListener("helium"), auto.ensureListener("helium")]);
  expect(calls.filter((c) => c.path === "/api/session")).toHaveLength(1);
  expect(calls.find((c) => c.path.endsWith("/model"))?.body).toEqual({
    model: { id: "gemini-neon", providerID: "freecode" },
  });
});

it("counts DeepSeek's replies by day and Helium's by week", () => {
  const path = join(home, "opencode.db");
  const db = new DatabaseSync(path);
  db.exec("create table session_message (type text, time_created integer, data text)");
  const insert = db.prepare("insert into session_message values ('assistant', ?, ?)");
  const now = new Date(2026, 11, 27, 12);
  const add = (id: string, count: number, daysAgo: number) => {
    db.exec("begin");
    for (let i = 0; i < count; i++)
      insert.run(now.getTime() - daysAgo * 24 * 3_600_000, JSON.stringify({ model: { id } }));
    db.exec("commit");
  };
  add("free", 30_000, 1);
  add("gemini-neon", 899, 6);
  add("gemini-neon", 50, 7);
  expect(replyCapReached(path, "deepseek", now)).toBeNull();
  expect(replyCapReached(path, "helium", now)).toBeNull();
  add("gemini-neon", 1, 0);
  expect(replyCapReached(path, "helium", now)).toContain("900 replies in 7 days");
  expect(replyCapReached(path, "deepseek", now)).toBeNull();
  add("free", 30_000, 0);
  expect(replyCapReached(path, "deepseek", now)).toContain("30000 replies a day");
  db.close();
});
