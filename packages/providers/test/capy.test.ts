import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AgentEvent } from "@codeden/contracts";
import { SessionOptions, UserInput } from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CapyAdapter } from "../src/capy/adapter";
import {
  CapyClient,
  CapyModelRejectedError,
  CapyRateLimitError,
  CapyUnauthorizedError,
} from "../src/capy/client";
import { capyModelsFromList } from "../src/capy/models";
import { CapySession } from "../src/capy/session";

// ---------------------------------------------------------------------------
// A fake Capy server: records the requests and their bodies, never the real API.
// ---------------------------------------------------------------------------

interface Fake {
  url: string;
  requests: string[];
  bodies: Record<string, unknown>;
  waitForRequest: (method: string, url: string) => Promise<void>;
  close: () => Promise<void>;
}

async function fake(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<Fake> {
  const requests: string[] = [];
  const bodies: Record<string, unknown> = {};
  const waiters = new Map<string, Array<() => void>>();
  const waitForRequest = (method: string, url: string) => {
    const key = `${method} ${url}`;
    return new Promise<void>((resolve) => {
      const list = waiters.get(key) ?? [];
      list.push(resolve);
      waiters.set(key, list);
    });
  };
  const server: Server = createServer((req, res) => {
    const key = `${req.method} ${req.url}`;
    requests.push(key);
    for (const resolve of waiters.get(key) ?? []) resolve();
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => handler(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    bodies,
    waitForRequest,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** One SSE frame: `event: <name>` and a `data:` line. */
function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function capyModel(id: string, name: string) {
  return {
    id,
    name,
    billing: "Capy API",
    route: "capy",
    reasoningModes: [],
    flex: false,
    fast: false,
    pro: false,
    ultrafast: false,
  };
}

function sessionOptions(model?: string): SessionOptions {
  return SessionOptions.parse({
    sessionId: "s1",
    role: "orchestrator",
    cwd: "/tmp/capy",
    autonomy: "auto",
    ...(model ? { model } : {}),
  });
}

/** The turn's events, up to and including its terminal event. */
async function collectTurn(session: CapySession): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const ev of session.events) {
    out.push(ev);
    if (ev.type === "turn.completed" || ev.type === "turn.failed" || ev.type === "turn.interrupted")
      break;
  }
  return out;
}

const servers: Fake[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

// ---------------------------------------------------------------------------
// Client: model list, thread creation, 401, 429, refused model.
// ---------------------------------------------------------------------------

describe("Capy client", () => {
  it("offers only the allowed model and creates the thread on a device", async () => {
    const f = await fake((req, res, body) => {
      if (req.method === "GET" && req.url === "/api/v1/models") {
        json(res, 200, {
          items: [
            capyModel("particle/particle-1", "Particle-1"),
            capyModel("ad-1", "Ad One"),
            capyModel("ad-2", "Ad Two"),
            capyModel("ad-3", "Ad Three"),
          ],
          default: { modelId: "particle/particle-1", source: "platform", skipped: [] },
        });
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/threads") {
        f.bodies[`${req.method} ${req.url}`] = JSON.parse(body);
        json(res, 200, { id: "th-1", status: "idle" });
        return;
      }
      json(res, 404, {});
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const models = await client.listModels();
    const offered = capyModelsFromList(models.items ?? []);
    expect(offered.map((m) => m.id)).toEqual(["particle/particle-1"]);
    const thread = await client.createThread({
      message: "hi",
      modelId: "particle/particle-1",
      deviceId: "dev-1",
      workspaceRoot: "/tmp/w",
    });
    expect(thread.id).toBe("th-1");
    expect(f.bodies["POST /api/v1/threads"]).toMatchObject({
      message: "hi",
      model: { modelId: "particle/particle-1" },
      device: { deviceId: "dev-1", workspace: { kind: "linked", root: "/tmp/w" } },
    });
  });

  it("never retries a 401", async () => {
    const f = await fake((_req, res) => {
      json(res, 401, { _tag: "capy/Unauthorized" });
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const err = await client.listDocks().then(
      () => null,
      (e) => e,
    );
    expect(err).toBeInstanceOf(CapyUnauthorizedError);
    expect(f.requests).toEqual(["GET /api/v1/docks"]);
  });

  it("respects the retry-after header on a 429", async () => {
    const f = await fake((_req, res) => {
      res.writeHead(429, { "retry-after": "2", "content-type": "application/json" });
      res.end(JSON.stringify({ _tag: "capy/RateLimited", retryAfterSeconds: 9 }));
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const err = await client.listDocks().then(
      () => null,
      (e) => e,
    );
    expect(err).toBeInstanceOf(CapyRateLimitError);
    expect((err as CapyRateLimitError).retryAfterMs).toBe(2000);
  });

  it("reads the wait from the 429 body when the header is absent", async () => {
    const f = await fake((_req, res) => {
      json(res, 429, { _tag: "capy/RateLimited", retryAfterSeconds: 3 });
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const err = await client.listDocks().then(
      () => null,
      (e) => e,
    );
    expect(err).toBeInstanceOf(CapyRateLimitError);
    expect((err as CapyRateLimitError).retryAfterMs).toBe(3000);
  });

  it("refuses a model Capy does not allow by name", async () => {
    const f = await fake((req, res) => {
      if (req.method === "POST" && req.url === "/api/v1/threads") {
        json(res, 400, { _tag: "ModelSelection.Rejected", modelId: "ad-1", message: "no" });
        return;
      }
      json(res, 404, {});
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const err = await client
      .createThread({ message: "hi", modelId: "ad-1", deviceId: "dev-1", workspaceRoot: "/tmp" })
      .then(
        () => null,
        (e) => e,
      );
    expect(err).toBeInstanceOf(CapyModelRejectedError);
    expect((err as CapyModelRejectedError).modelId).toBe("ad-1");
  });
});

/** Capy's side of a chat: one thread whose stream the test writes to. */
async function capyThread() {
  const streams: ServerResponse[] = [];
  const posted: { url: string; body: Record<string, unknown> }[] = [];
  const f = await fake((req, res, body) => {
    const url = req.url ?? "";
    if (req.method === "GET" && url.startsWith("/api/v1/threads/th-1/stream")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      streams.push(res);
      return;
    }
    posted.push({ url, body: body ? JSON.parse(body) : {} });
    json(res, 200, { id: url === "/api/v1/threads" ? "th-1" : "msg-2", status: "idle" });
  });
  servers.push(f);
  const stream = async (n = 0): Promise<ServerResponse> => {
    await vi.waitFor(() => expect(streams.length).toBeGreaterThan(n));
    return streams[n] as ServerResponse;
  };
  return { f, stream, posted };
}
const open = (url: string, extra: Partial<SessionOptions> = {}) =>
  new CapySession(
    { ...sessionOptions(), ...extra },
    new CapyClient({ token: "tok", baseUrl: url }),
    "dev-1",
    { reconnectMs: 10, silenceMs: 5_000 },
  );
const message = (id: string, data: Record<string, unknown>) =>
  `id: ${id}\n${frame("transcript", { id, ...data })}`;
const texts = (events: AgentEvent[]) =>
  events.flatMap((e) =>
    e.type === "item.completed" && e.item.kind === "assistant_message" ? [e.item.text] : [],
  );
const go = UserInput.parse({ text: "hello" });

describe("Capy session", () => {
  it("shows the work and ends with the run, while the stream stays open", async () => {
    const { f, stream, posted } = await capyThread();
    const session = open(f.url, { systemPrompt: "Be careful." });
    await session.send(go);
    const events = collectTurn(session);
    const s = await stream();
    s.write(frame("status", { threadId: "th-1", status: "idle" }));
    s.write(message("m1", { source: "user", text: "hello" }));
    s.write(frame("run", { phase: "start" }));
    s.write(message("m2", { source: "tool", tool: "bash", text: "ok" }));
    s.write(message("m3", { source: "assistant", text: "Done." }));
    s.write(frame("run", { phase: "end" }));
    const seen = await events;
    expect(seen.at(-1)).toMatchObject({ type: "turn.completed" });
    expect(texts(seen)).toEqual(["Done."]);
    expect(seen).toContainEqual(
      expect.objectContaining({ item: expect.objectContaining({ toolName: "bash" }) }),
    );
    expect(session.resumeToken()).toBe("th-1");
    expect(posted[0]?.body).toMatchObject({
      message: expect.stringMatching(/^Be careful\.[\s\S]*hello$/),
      device: { deviceId: "dev-1", workspace: { kind: "linked", root: "/tmp/capy" } },
    });
  });

  it("carries on after a dropped stream without repeating anything", async () => {
    const { f, stream } = await capyThread();
    const session = open(f.url);
    await session.send(go);
    const events = collectTurn(session);
    const first = await stream();
    first.write(message("m1", { source: "assistant", text: "One" }));
    first.end();
    const second = await stream(1);
    expect(f.requests.at(-1)).toContain("after=m1");
    second.write(message("m1", { source: "assistant", text: "One" }));
    second.write(message("m2", { source: "assistant", text: "Two" }));
    second.write(frame("status", { threadId: "th-1", status: "idle" }));
    expect(texts(await events)).toEqual(["One", "Two"]);
  });

  it("sends a later message to the same thread and reads only what follows it", async () => {
    const { f, stream, posted } = await capyThread();
    const session = open(f.url, { resumeToken: "th-1", systemPrompt: "Be careful." });
    await session.send(go);
    await stream();
    expect(posted[0]).toMatchObject({
      url: "/api/v1/threads/th-1/message",
      body: { text: "hello", model: { modelId: "particle/particle-1" } },
    });
    expect(f.requests.at(-1)).toContain("after=msg-2");
    await session.interrupt();
  });

  it("stops the thread in Capy too when the user stops the turn", async () => {
    const { f, stream, posted } = await capyThread();
    const session = open(f.url);
    await session.send(go);
    await stream();
    await session.interrupt();
    expect((await collectTurn(session)).at(-1)).toMatchObject({ type: "turn.interrupted" });
    expect(posted.map((p) => p.url)).toContain("/api/v1/threads/th-1/interrupt");
  });

  it("fails when the thread failed", async () => {
    const { f, stream } = await capyThread();
    const session = open(f.url);
    await session.send(go);
    (await stream()).write(frame("status", { threadId: "th-1", status: "failed" }));
    expect((await collectTurn(session)).at(-1)).toMatchObject({ type: "turn.failed" });
  });

  it.each([
    [401, {}, { _tag: "capy/Unauthorized" }, "auth"],
    [429, { "retry-after": "1" }, { _tag: "capy/RateLimited" }, "usage_limit"],
    [400, {}, { _tag: "ModelSelection.Rejected", modelId: "ad-1", message: "no" }, "fatal"],
  ])("fails the turn when Capy answers %i", async (status, headers, body, kind) => {
    const f = await fake((_req, res) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    });
    servers.push(f);
    const session = open(f.url);
    await session.send(go);
    expect((await collectTurn(session)).at(-1)).toMatchObject({
      type: "turn.failed",
      error: { kind },
    });
  });
});

describe("Capy adapter", () => {
  const dock = (id: string, name: string, online = true) => ({ id, name, online, available: true });

  async function open(docks: unknown, status = 200, resumeToken?: string) {
    const server = await fake((req, res) =>
      req.url === "/api/v1/docks" ? json(res, status, docks) : json(res, 200, { id: "t1" }),
    );
    servers.push(server);
    const adapter = new CapyAdapter({ baseUrl: server.url, computerName: "My-PC" });
    const session = adapter.openSession({
      ...sessionOptions(),
      env: { CAPY_API_KEY: "test-token" },
      ...(resumeToken ? { resumeToken } : {}),
    });
    return { server, session };
  }

  it("starts threads on this computer, found by its name", async () => {
    const bodies: string[] = [];
    const server = await fake((req, res, body) => {
      if (req.url === "/api/v1/docks")
        return json(res, 200, { docks: [dock("other", "Laptop"), dock("mine", "my-pc")] });
      bodies.push(body);
      json(res, 500, {});
    });
    servers.push(server);
    const session = await new CapyAdapter({
      baseUrl: server.url,
      computerName: "My-PC",
    }).openSession({ ...sessionOptions(), env: { CAPY_API_KEY: "test-token" } });
    await session.send(UserInput.parse({ text: "hi" }));
    await collectTurn(session as CapySession);
    expect(JSON.parse(bodies[0] ?? "{}").device.deviceId).toBe("mine");
    await session.close();
  });

  it("never picks another computer", async () => {
    const { session } = await open({ docks: [dock("other", "Laptop")] });
    await expect(session).rejects.toMatchObject({
      code: "no_device",
      message: expect.stringContaining("Laptop"),
    });
  });

  it("says when this computer is not paired, not running, or the token is refused", async () => {
    await expect((await open({ docks: [] })).session).rejects.toMatchObject({ code: "no_device" });
    await expect(
      (await open({ docks: [dock("mine", "My-PC", false)] })).session,
    ).rejects.toMatchObject({ code: "device_offline" });
    await expect((await open({}, 401)).session).rejects.toMatchObject({ code: "not_logged_in" });
    await expect((await open({}, 500)).session).rejects.toMatchObject({
      code: "devices_unavailable",
    });
  });

  it("reopens a thread without looking for the computer again", async () => {
    const { server, session } = await open({ docks: [] }, 200, "t1");
    const opened = await session;
    expect(server.requests).toEqual([]);
    await opened.close();
  });
});
