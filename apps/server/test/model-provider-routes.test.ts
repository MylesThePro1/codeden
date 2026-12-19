import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../src";

const TOKEN = "t".repeat(64);

describe("model provider metadata routes", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it("serves templates, probes local servers and refreshes the catalog on request", async () => {
    const catalogServer = createServer((req, res) => {
      if (req.url !== "/api.json") return void res.writeHead(404).end();
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ one: { id: "one", name: "One", models: { m: { id: "m" } } } }));
    });
    await new Promise<void>((resolve) => catalogServer.listen(0, "127.0.0.1", resolve));
    const address = catalogServer.address();
    if (!address || typeof address === "string") throw new Error("no port");
    closers.push(
      () =>
        new Promise<void>((resolve, reject) =>
          catalogServer.close((error) => (error ? reject(error) : resolve())),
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

    const overview = await api("GET", "/model-providers");
    expect(overview.status).toBe(200);
    const overviewBody = overview.body as {
      templates: Array<{ id: string }>;
      catalog: { fetchedAt: string | null };
    };
    expect(overviewBody.templates.map((t) => t.id)).toContain("openai");
    expect(overviewBody.templates.map((t) => t.id)).toContain("ollama");
    expect(overviewBody.catalog.fetchedAt).toBeNull();

    const chains = await api("GET", "/model-providers/credential-chains");
    expect(chains.status).toBe(200);
    expect((chains.body as Array<{ templateId: string }>).map((c) => c.templateId)).toContain(
      "bedrock",
    );

    const probes = await api("POST", "/model-providers/probe-local");
    expect(probes.status).toBe(200);
    const states = probes.body as Array<{ templateId: string; state: string }>;
    expect(states.map((p) => p.templateId)).toEqual(
      expect.arrayContaining(["ollama", "lmstudio", "vllm", "sglang", "llama-cpp"]),
    );
    expect(states.every((p) => p.state !== "ready")).toBe(true);

    const patched = await api("PATCH", "/settings", {
      providers: { catalog: { url: `http://127.0.0.1:${address.port}/api.json` } },
    });
    expect(patched.status).toBe(200);
    const refreshed = await api("POST", "/model-providers/catalog/refresh");
    expect(refreshed.body).toMatchObject({ providerCount: 1, modelCount: 1 });
    const found = await api("GET", "/model-providers/catalog/search?q=one");
    expect((found.body as { providers: Array<{ id: string }> }).providers[0]?.id).toBe("one");
  }, 90_000);
});
