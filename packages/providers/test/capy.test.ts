import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AgentEvent } from "@codeden/contracts";
import { SessionOptions, UserInput } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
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
            capyModel("particle-1", "Particle-1"),
            capyModel("ad-1", "Ad One"),
            capyModel("ad-2", "Ad Two"),
            capyModel("ad-3", "Ad Three"),
          ],
          default: { modelId: "particle-1", source: "platform", skipped: [] },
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
    expect(offered.map((m) => m.id)).toEqual(["particle-1"]);
    const thread = await client.createThread({
      message: "hi",
      modelId: "particle-1",
      deviceId: "dev-1",
      workspaceRoot: "/tmp/w",
    });
    expect(thread.id).toBe("th-1");
    expect(f.bodies["POST /api/v1/threads"]).toMatchObject({
      message: "hi",
      model: { modelId: "particle-1" },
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

// ---------------------------------------------------------------------------
// Session: a normal turn, a stop, a 401, a 429, a refused model.
// ---------------------------------------------------------------------------

describe("Capy session", () => {
  it("runs a normal turn: assistant text becomes deltas and the turn completes", async () => {
    const f = await fake((req, res) => {
      if (req.method === "POST" && req.url === "/api/v1/threads") {
        json(res, 200, { id: "th-1", status: "idle" });
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/threads/th-1/stream") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(frame("assistant", { callId: "c1", text: "Hel" }));
        res.write(frame("assistant", { callId: "c1", text: "lo" }));
        res.write(frame("done", {}));
        res.end();
        return;
      }
      json(res, 404, {});
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const session = new CapySession(sessionOptions(), client, "dev-1");
    await session.send(UserInput.parse({ text: "hello" }));
    const events = await collectTurn(session);
    expect(events.map((e) => e.type)).toEqual([
      "thread.started",
      "turn.started",
      "item.started",
      "item.completed",
      "item.started",
      "item.delta",
      "item.delta",
      "item.completed",
      "turn.completed",
    ]);
    const deltas = events.filter((e) => e.type === "item.delta");
    expect(deltas.map((d) => (d as { delta: { text: string } }).delta.text)).toEqual(["Hel", "lo"]);
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "turn.completed", stopReason: "end_turn" });
  });

  it("stops a turn on interrupt", async () => {
    let openStream: ServerResponse | undefined;
    const f = await fake((req, res) => {
      if (req.method === "POST" && req.url === "/api/v1/threads") {
        json(res, 200, { id: "th-1", status: "idle" });
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/threads/th-1/stream") {
        openStream = res;
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(frame("assistant", { callId: "c1", text: "Hel" }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/threads/th-1/interrupt") {
        json(res, 200, { id: "r1", deduped: false });
        openStream?.end();
        return;
      }
      json(res, 404, {});
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const session = new CapySession(sessionOptions(), client, "dev-1");
    const done = session.send(UserInput.parse({ text: "hello" }));
    await f.waitForRequest("GET", "/api/v1/threads/th-1/stream");
    await session.interrupt();
    await done;
    const events = await collectTurn(session);
    expect(events.map((e) => e.type)).toEqual([
      "thread.started",
      "turn.started",
      "item.started",
      "item.completed",
      "item.started",
      "item.delta",
      "turn.interrupted",
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "turn.interrupted",
      reason: "user",
    });
  });

  it("fails a turn on a 401", async () => {
    const f = await fake((_req, res) => {
      json(res, 401, { _tag: "capy/Unauthorized" });
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const session = new CapySession(sessionOptions(), client, "dev-1");
    await expect(session.send(UserInput.parse({ text: "hello" }))).rejects.toThrow(
      CapyUnauthorizedError,
    );
  });

  it("fails a turn on a 429 with the wait it asks for", async () => {
    const f = await fake((req, res) => {
      if (req.method === "POST" && req.url === "/api/v1/threads") {
        json(res, 200, { id: "th-1", status: "idle" });
        return;
      }
      if (req.method === "GET" && req.url === "/api/v1/threads/th-1/stream") {
        res.writeHead(429, { "retry-after": "1", "content-type": "application/json" });
        res.end(JSON.stringify({ _tag: "capy/RateLimited", retryAfterSeconds: 1 }));
        return;
      }
      json(res, 404, {});
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const session = new CapySession(sessionOptions(), client, "dev-1");
    await session.send(UserInput.parse({ text: "hello" }));
    const events = await collectTurn(session);
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "turn.failed" });
    expect((last as { error: { kind: string } }).error.kind).toBe("usage_limit");
  });

  it("refuses a turn on a model Capy does not allow by name", async () => {
    const f = await fake((req, res) => {
      if (req.method === "POST" && req.url === "/api/v1/threads") {
        json(res, 400, { _tag: "ModelSelection.Rejected", modelId: "ad-1", message: "no" });
        return;
      }
      json(res, 404, {});
    });
    servers.push(f);
    const client = new CapyClient({ token: "tok", baseUrl: f.url });
    const session = new CapySession(sessionOptions("ad-1"), client, "dev-1");
    await expect(session.send(UserInput.parse({ text: "hello" }))).rejects.toThrow(
      CapyModelRejectedError,
    );
  });
});
