import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../src";

const TOKEN = "t".repeat(64);
const KEY = "sk-route-test-secret-9876";

describe("model provider routes", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it("adds a preset, stores its key out of settings, tests and discovers it", async () => {
    const endpoint = createServer((req, res) => {
      if (req.url !== "/v1/models") return void res.writeHead(404).end();
      if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401).end();
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "worker", context_length: 16000 }] }));
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;
    closers.push(
      () =>
        new Promise<void>((resolve, reject) =>
          endpoint.close((error) => (error ? reject(error) : resolve())),
        ),
    );

    const home = mkdtempSync(join(tmpdir(), "coden-mpr-"));
    const server = await startServer({
      port: 0,
      dataDir: home,
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
    });
    closers.push(() => server.close({ stopRunner: true }));
    const api = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${server.url}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as unknown };
    };

    const added = await api("PUT", "/model-providers/router", {
      name: "Router",
      kind: "openai-compatible",
      baseUrl: base,
      authHeader: "authorization-bearer",
      credential: { type: "keychain" },
      enabled: true,
      local: false,
    });
    expect(added.status).toBe(200);
    expect((added.body as { baseUrl: string }).baseUrl).toBe(`${base}/v1`);

    expect((await api("PUT", "/model-providers/router/key", { value: KEY })).status).toBe(200);
    expect((await api("GET", "/model-providers/keys")).body).toEqual({ keys: { router: true } });

    const tested = await api("POST", "/model-providers/router/test");
    expect(tested.body).toMatchObject({
      state: "ready",
      models: [{ id: "worker", contextWindow: 16000 }],
    });
    expect((await api("POST", "/model-providers/router/discover")).body).toMatchObject({
      providerId: "router",
      source: "endpoint",
    });

    const listed = await api("GET", "/model-providers");
    expect(JSON.stringify(listed.body)).not.toContain(KEY);
    expect(readFileSync(join(home, "settings.json"), "utf8")).not.toContain(KEY);

    expect((await api("DELETE", "/model-providers/router")).status).toBe(200);
    expect((await api("GET", "/model-providers/keys")).body).toEqual({ keys: {} });
  }, 60_000);

  it("refuses a URL carrying a key, a bad preset and an unknown id by name", async () => {
    const home = mkdtempSync(join(tmpdir(), "coden-mpr2-"));
    const server = await startServer({
      port: 0,
      dataDir: home,
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
    });
    closers.push(() => server.close({ stopRunner: true }));
    const api = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${server.url}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as { error?: { code?: string } } };
    };
    const base = {
      name: "X",
      kind: "openai-compatible",
      authHeader: "authorization-bearer",
      credential: { type: "none" },
      enabled: true,
      local: false,
    };
    const leaked = await api("PUT", "/model-providers/x", {
      ...base,
      baseUrl: "https://x.example/v1?api_key=sk-in-the-url",
    });
    expect(leaked.status).toBe(400);
    expect(leaked.body.error?.code).toBe("invalid_url");

    const badId = await api("PUT", "/model-providers/Bad_Id", {
      ...base,
      baseUrl: "https://x.example/v1",
    });
    expect(badId.status).toBe(400);

    const unknown = await api("POST", "/model-providers/nope/test");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error?.code).toBe("unknown_model_provider");
  }, 60_000);
});
