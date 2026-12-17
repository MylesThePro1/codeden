import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderInfo } from "@codeden/contracts";
import { ModelProviderTemplate } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ModelProviderService } from "../src/services/model-providers/model-provider-service";
import { probeLocalTemplate } from "../src/services/model-providers/probe";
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
  const secrets = new MemorySecretStore();
  const logs: string[] = [];
  const service = new ModelProviderService({
    settings,
    secrets,
    home,
    userHome: home,
    env: () => env,
    log: (message) => logs.push(message),
  });
  return { home, settings, secrets, logs, service };
}

const agent = (): ProviderInfo => ({
  id: "opencode",
  displayName: "OpenCode",
  capabilities: {
    resume: true,
    steer: true,
    interrupt: true,
    approvals: true,
    userQuestions: true,
    subagents: true,
    rollback: false,
    fork: false,
    images: true,
    planMode: false,
    reasoningEffort: true,
    mcp: true,
    skills: true,
    customModelProviders: true,
  },
  models: [],
});

const KEY = "sk-super-secret-value-123";

describe("model providers: discovery, keys and honest states", () => {
  it("lists the endpoint's models, keeps the key out of settings, config and logs", async () => {
    const endpoint = await fake((req, res) => {
      if (req.url !== "/v1/models") return res.writeHead(404).end();
      if (req.headers.authorization !== `Bearer ${KEY}`) return res.writeHead(401).end();
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "worker", context_length: 8000 }] }));
    });
    const { home, service, logs } = makeService();
    service.upsert("router", {
      name: "Router",
      kind: "openai-compatible",
      baseUrl: endpoint.url,
      authHeader: "authorization-bearer",
      credential: { type: "keychain" },
      enabled: true,
      local: false,
    });
    await service.setKey("router", KEY);

    const tested = await service.test("router");
    expect(tested).toMatchObject({
      state: "ready",
      models: [{ id: "worker", contextWindow: 8000 }],
    });
    expect(service.get("router")?.health?.state).toBe("ready");

    const session = await service.sessionConfig();
    expect(session.providers).toEqual([
      expect.objectContaining({ id: "router", apiKeyEnv: "CODEDEN_MODEL_ROUTER_API_KEY" }),
    ]);
    expect(session.env).toEqual({ CODEDEN_MODEL_ROUTER_API_KEY: KEY });

    const settingsText = readFileSync(join(home, "settings.json"), "utf8");
    for (const text of [
      settingsText,
      JSON.stringify(service.list()),
      JSON.stringify(session.providers),
      logs.join("\n"),
    ]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain("super-secret");
    }
  });

  it("names an unreachable endpoint and falls back to the catalog, models marked unavailable", async () => {
    const catalogServer = await fake((req, res) => {
      if (req.url !== "/api.json") return res.writeHead(404).end();
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          alpha: {
            id: "alpha",
            name: "Alpha AI",
            api: "https://api.alpha.example/v1",
            env: ["ALPHA_KEY"],
            models: {
              "alpha-1": {
                id: "alpha-1",
                name: "Alpha One",
                limit: { context: 32000 },
                tool_call: true,
              },
              "alpha-2": { id: "alpha-2", name: "Alpha Two" },
            },
          },
          beta: { id: "beta", name: "Beta", models: { "beta-1": { id: "beta-1" } } },
        }),
      );
    });
    const { settings, service } = makeService();
    settings.update({ providers: { catalog: { url: `${catalogServer.url}/api.json` } } });
    service.upsert("alpha", {
      name: "Alpha",
      kind: "openai-compatible",
      baseUrl: "http://127.0.0.1:1/v1",
      authHeader: "authorization-bearer",
      credential: { type: "none" },
      enabled: true,
      local: false,
    });

    const discovery = await service.discover("alpha");
    expect(discovery.source).toBe("catalog");
    expect(discovery.models.map((m) => m.id)).toEqual(["alpha-1", "alpha-2"]);
    expect(discovery.message).toMatch(/can't be reached|Keeping|Showing/);
    expect(service.get("alpha")?.health?.state).toBe("unreachable");

    const [withModels] = service.withModels([agent()]);
    const ids = withModels?.models.map((m) => m.id);
    expect(ids).toEqual(["alpha/alpha-1", "alpha/alpha-2"]);
    expect(withModels?.models[0]?.unavailable?.reason).toBe(service.get("alpha")?.health?.message);
  });

  it("adds nothing for a disabled preset and keeps the agent's own entry for a listed id", () => {
    const { service } = makeService();
    service.upsert("alpha", {
      name: "Alpha",
      kind: "openai-compatible",
      baseUrl: "https://alpha.example/v1",
      authHeader: "authorization-bearer",
      credential: { type: "none" },
      enabled: true,
      local: false,
      models: [{ id: "one" }],
    });
    const [listed] = service.withModels([
      {
        ...agent(),
        models: [
          {
            id: "alpha/one",
            label: "Alpha One, from the agent",
            efforts: [],
            dataPolicy: {
              training: "unknown",
              retention: "unknown",
              source: null,
              checkedAt: null,
            },
          },
        ],
      },
    ]);
    expect(listed?.models).toHaveLength(1);
    expect(listed?.models[0]?.label).toBe("Alpha One, from the agent");

    service.upsert("alpha", {
      name: "Alpha",
      kind: "openai-compatible",
      baseUrl: "https://alpha.example/v1",
      authHeader: "authorization-bearer",
      credential: { type: "none" },
      enabled: false,
      local: false,
    });
    expect(service.withModels([agent()])[0]?.models).toEqual([]);
  });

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

  it("refuses a base URL that carries a key or a password", () => {
    const { service } = makeService();
    for (const baseUrl of [
      "https://user:pass@alpha.example/v1",
      "https://alpha.example/v1?api_key=sk-leaked",
    ]) {
      expect(() =>
        service.upsert("alpha", {
          name: "Alpha",
          kind: "openai-compatible",
          baseUrl,
          authHeader: "authorization-bearer",
          credential: { type: "none" },
          enabled: true,
          local: false,
        }),
      ).toThrow(/must not carry|put the key in the keychain/);
    }
  });

  it("detects credential chains by name only", () => {
    const { service } = makeService({ AWS_PROFILE: "personal", AZURE_TENANT_ID: "tenant-value" });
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
    const result = await probeLocalTemplate(template(`${endpoint.url}/v1`));
    expect(result).toMatchObject({ state: "ready", models: [{ id: "llama" }] });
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
    const result = await probeLocalTemplate(template(`${endpoint.url}/v1`));
    expect(result.state).toBe("auth");
  });

  it("not running when nothing listens", async () => {
    const result = await probeLocalTemplate(template("http://127.0.0.1:1/v1"), {
      timeoutMs: 200,
    });
    expect(result.state).toBe("not-running");
    expect(result.message).toMatch(/isn't running/);
  });
});
