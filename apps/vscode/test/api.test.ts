import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { CodeDenApi, CodeDenApiError, pendingApprovals, type Snapshot } from "../src/api";

interface Seen {
  method?: string;
  url?: string;
  auth?: string;
  contentType?: string;
  body: string;
}

type Reply = { status?: number; json?: unknown; text?: string };

/** A local HTTP server that answers every request with `reply` and records what it saw. */
async function fakeServer(reply: (seen: Seen) => Reply) {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const entry: Seen = {
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        contentType: req.headers["content-type"],
        body,
      };
      seen.push(entry);
      const answer = reply(entry);
      res.statusCode = answer.status ?? 200;
      res.setHeader("content-type", "application/json");
      res.end(answer.text ?? (answer.json === undefined ? "" : JSON.stringify(answer.json)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const servers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((close) => close()));
});

async function serve(reply: (seen: Seen) => Reply) {
  const server = await fakeServer(reply);
  servers.push(server.close);
  return server;
}

describe("CodeDenApi", () => {
  it("reads the snapshot with the bearer token", async () => {
    const server = await serve(() => ({ json: { seq: 7, projects: [], sessions: [], inbox: [] } }));
    const api = new CodeDenApi({ baseUrl: server.url, token: "cdm_test" });
    const snapshot = await api.snapshot();
    expect(snapshot.projects).toEqual([]);
    expect(server.seen[0]).toMatchObject({
      method: "GET",
      url: "/api/snapshot",
      auth: "Bearer cdm_test",
    });
  });

  it("allows a trailing slash on the server URL", async () => {
    const server = await serve(() => ({ json: { ok: true } }));
    const api = new CodeDenApi({ baseUrl: `${server.url}/`, token: "t" });
    await api.health();
    expect(server.seen[0]?.url).toBe("/api/health");
  });

  it("sends a message as a queued user input", async () => {
    const server = await serve(() => ({ json: { status: "queued" } }));
    const api = new CodeDenApi({ baseUrl: server.url, token: "t" });
    const result = await api.sendMessage("s-1", "hello");
    expect(result.status).toBe("queued");
    expect(server.seen[0]).toMatchObject({
      method: "POST",
      url: "/api/sessions/s-1/messages",
      contentType: "application/json",
    });
    expect(JSON.parse(server.seen[0]?.body ?? "{}")).toEqual({
      input: { text: "hello", attachments: [] },
      whenBusy: "queue",
    });
  });

  it("answers an approval with the web UI's response shape", async () => {
    const server = await serve(() => ({}));
    const api = new CodeDenApi({ baseUrl: server.url, token: "t" });
    await api.respond("s-1", "req-9", "allow_once");
    expect(server.seen[0]?.url).toBe("/api/sessions/s-1/respond");
    expect(JSON.parse(server.seen[0]?.body ?? "{}")).toEqual({
      requestId: "req-9",
      response: { kind: "approval", decision: "allow_once" },
    });
  });

  it("reports an HTTP error with its status and the server's message", async () => {
    const server = await serve(() => ({
      status: 401,
      text: '{"error":{"code":"unauthorized","message":"Missing or invalid token"}}',
    }));
    const api = new CodeDenApi({ baseUrl: server.url, token: "bad" });
    const error = await api.snapshot().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CodeDenApiError);
    expect(error).toMatchObject({ status: 401 });
    expect(String(error)).toContain("Missing or invalid token");
  });

  it("reports an unreachable server as status 0", async () => {
    const api = new CodeDenApi({ baseUrl: "http://127.0.0.1:1", token: "t", timeoutMs: 2000 });
    const error = await api.health().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CodeDenApiError);
    expect(error).toMatchObject({ status: 0 });
  });
});

describe("pendingApprovals", () => {
  const item = (over: Record<string, unknown>) => ({
    id: "i",
    kind: "approval",
    status: "open",
    title: "t",
    sessionId: "s",
    requestId: "r",
    ...over,
  });
  it("keeps open approvals that can be answered, drops the rest", () => {
    const snapshot = {
      inbox: [
        item({ id: "keep" }),
        item({ id: "resolved", status: "resolved" }),
        item({ id: "no-request", requestId: null }),
        item({ id: "no-session", sessionId: null }),
        item({ id: "question", kind: "question" }),
      ],
    } as unknown as Snapshot;
    expect(pendingApprovals(snapshot).map((entry) => entry.id)).toEqual(["keep"]);
  });
});
