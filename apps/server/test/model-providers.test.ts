import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelProviderTemplate, type RouterConfig } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ModelProviderService } from "../src/services/model-providers/model-provider-service";
import { probeLocalTemplate } from "../src/services/model-providers/probe";
import {
  assertSafeRouterBaseUrl,
  discoverRouterModels,
  routerRuntime,
} from "../src/services/routers/router-service";
import { MemorySecretStore } from "../src/services/secrets";
import { SettingsStore } from "../src/settings-store";

interface Fake {
  url: string;
  requests: string[];
  close: () => Promise<void>;
}

const servers: Fake[] = [];

async function fake(
  handler: (
    req: { url?: string; method?: string; headers: Record<string, unknown> },
    res: {
      writeHead: (
        status: number,
        headers?: Record<string, string>,
      ) => { end: (body?: string) => void };
    },
  ) => void,
): Promise<Fake> {
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    req.resume();
    req.on("end", () =>
      handler(
        { url: req.url, method: req.method, headers: req.headers },
        {
          writeHead: (status, headers) => {
            res.writeHead(status, headers);
            return { end: (body?: string) => res.end(body) };
          },
        },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const entry: Fake = {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
  servers.push(entry);
  return entry;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

function makeService(env: NodeJS.ProcessEnv = {}) {
  const home = mkdtempSync(join(tmpdir(), "coden-mp-"));
  const settings = new SettingsStore(join(home, "settings.json"));
  const service = new ModelProviderService({
    settings,
    home,
    userHome: home,
    env: () => env,
  });
  return { home, settings, service };
}

const router = (over: Partial<RouterConfig> = {}): RouterConfig => ({
  id: "alpha",
  name: "Alpha",
  baseUrl: "https://alpha.example/v1",
  models: [],
  modelsAt: null,
  modelsError: null,
  ...over,
});

describe("model provider metadata", () => {
  it("reads a catalog fixture on demand only, within bounds", async () => {
    const catalogServer = await fake((req, res) => {
      if (req.url !== "/api.json") return res.writeHead(404).end();
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          one: {
            id: "one",
            name: "One",
            models: { m: { id: "m", name: "M", unknown_field: { deep: true } } },
          },
        }),
      );
    });
    const { settings, service } = makeService();
    settings.update({ providers: { catalog: { url: `${catalogServer.url}/api.json` } } });
    expect(service.catalogStatus()).toMatchObject({ fetchedAt: null, providerCount: 0 });
    expect(catalogServer.requests).toEqual([]);

    const status = await service.refreshCatalog();
    expect(status).toMatchObject({ providerCount: 1, modelCount: 1, stale: false });
    expect(catalogServer.requests).toEqual(["GET /api.json"]);
    expect(service.searchCatalog("one")[0]).toMatchObject({ id: "one", name: "One" });
    expect(service.searchCatalog("m")[0]?.models[0]).toMatchObject({ id: "m" });
  });

  it("detects credential chains by name only", () => {
    const { service } = makeService({
      AWS_PROFILE: "personal",
      AZURE_TENANT_ID: "tenant-value",
    });
    const chains = service.credentialChains();
    expect(chains.find((c) => c.templateId === "bedrock")).toMatchObject({
      chain: "aws-sigv4",
      detected: true,
      signals: ["AWS_PROFILE"],
    });
    expect(chains.find((c) => c.templateId === "azure-foundry")).toMatchObject({
      detected: true,
      signals: ["AZURE_TENANT_ID"],
    });
    expect(chains.find((c) => c.templateId === "vertex")?.detected).toBe(false);
    expect(JSON.stringify(chains)).not.toContain("personal");
    expect(JSON.stringify(chains)).not.toContain("tenant-value");
  });

  it("refuses a base URL that would put a key in settings", () => {
    expect(() => assertSafeRouterBaseUrl("https://router.example/v1")).not.toThrow();
    expect(() =>
      assertSafeRouterBaseUrl("https://router.example/v1?api-version=2024-10-21"),
    ).not.toThrow();
    for (const bad of [
      "https://user:pass@router.example/v1",
      "https://router.example/v1?api_key=sk-leaked",
      "ftp://router.example/v1",
    ]) {
      expect(() => assertSafeRouterBaseUrl(bad)).toThrow(/provider URL/i);
    }
  });

  it("skips a provider turned off and resolves an env credential by name", async () => {
    const secrets = new MemorySecretStore();
    const off = router({ enabled: false });
    expect(await routerRuntime([off], secrets, {})).toEqual([]);
    const env = router({ credential: { type: "env", name: "ALPHA_KEY" } });
    const runtime = await routerRuntime([env], secrets, { ALPHA_KEY: "k-from-env" });
    expect(runtime[0]).toMatchObject({ id: "alpha", apiKey: "k-from-env" });
  });

  it("discovers a native-shaped provider through its own model list", async () => {
    const endpoint = await fake((req, res) => {
      if (!req.url?.startsWith("/v1/models")) return res.writeHead(404).end();
      if (req.headers["x-api-key"] !== "anthropic-key") return res.writeHead(401).end();
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          data: [{ id: "claude-x", display_name: "Claude X" }],
          has_more: false,
        }),
      );
    });
    const found = await discoverRouterModels(
      { baseUrl: endpoint.url, models: [], kind: "anthropic-native" },
      "anthropic-key",
    );
    expect(found.modelsError).toBeNull();
    expect(found.models).toEqual([{ id: "claude-x", label: "Claude X" }]);
    expect(found.modelsAt).not.toBeNull();

    const previous = [{ id: "claude-x", label: "Claude X" }];
    const refused = await discoverRouterModels(
      { baseUrl: endpoint.url, models: previous, kind: "anthropic-native" },
      "wrong",
    );
    expect(refused.modelsError).toMatch(/valid API key/);
    expect(refused.models).toEqual(previous);
  });
});

describe("local provider probes name their state", () => {
  const template = (baseUrl: string) =>
    ModelProviderTemplate.parse({
      id: "ollama",
      name: "Ollama",
      kind: "openai-compatible",
      baseUrl,
      status: "local",
    });

  it("ready when the model list answers", async () => {
    const endpoint = await fake((_req, res) =>
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "llama" }] })),
    );
    expect(await probeLocalTemplate(template(`${endpoint.url}/v1`))).toMatchObject({
      state: "ready",
      models: [{ id: "llama" }],
    });
  });

  it("wrong port when something else answers", async () => {
    const endpoint = await fake((_req, res) =>
      res.writeHead(200, { "content-type": "text/html" }).end("<html>hello</html>"),
    );
    const result = await probeLocalTemplate(template(`${endpoint.url}/v1`));
    expect(result.state).toBe("wrong-port");
    expect(result.message).toMatch(/isn't Ollama's API/);
  });

  it("auth when the server wants a key", async () => {
    const endpoint = await fake((_req, res) => res.writeHead(401).end());
    expect((await probeLocalTemplate(template(`${endpoint.url}/v1`))).state).toBe("auth");
  });

  it("not running when nothing listens", async () => {
    const result = await probeLocalTemplate(template("http://127.0.0.1:1/v1"), {
      timeoutMs: 200,
    });
    expect(result.state).toBe("not-running");
    expect(result.message).toMatch(/isn't running/);
  });
});
