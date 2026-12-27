import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FreecodeAutomation } from "../src/freecode/automation";

let home: string;
const PASSWORD = "test-password";

async function writeService(url: string): Promise<void> {
  const dir = join(home, "native", "desktop", "state", "opencode");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "service.json"), JSON.stringify({ url, password: PASSWORD }));
}

/** A fake engine that records the calls and answers the routes ensureListener uses. */
function fakeEngine(automations: { name: string; status?: string }[]) {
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
  // The prompt keeps the gateway flow: it is the listen instruction, not an engine bypass.
  expect((created?.body as { action: { prompt: string } }).action.prompt).toContain(
    "listen to CodeDen as deepseek",
  );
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
