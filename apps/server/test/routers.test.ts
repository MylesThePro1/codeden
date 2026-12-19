import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EventStore } from "../src/events/store";
import {
  parseRouterModels,
  RouterService,
  routerIdFromName,
} from "../src/services/routers/router-service";
import { MemorySecretStore } from "../src/services/secrets";
import { SettingsStore } from "../src/settings-store";

// Routers over a real settings file and keychain stand-in, against a local fake router. The
// model list is the router's own OpenAI-style /models answer.

let dir: string;
let settingsFile: string;
let settings: SettingsStore;
let secrets: MemorySecretStore;
let appended: unknown[][];
let router: FakeRouter;
let service: RouterService;

/** A tiny OpenAI-compatible router: /v1/models, with a key check. */
class FakeRouter {
  server: Server | undefined;
  url = "";
  models: unknown = {
    data: [{ id: "gpt-6.1-sol", context_length: 400000 }, { id: "claude-opus-5-5" }],
  };
  status = 200;
  key = "sk-test";

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const auth = req.headers.authorization;
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/v1/models") {
        if (auth !== `Bearer ${this.key}`) return send(401, { error: { message: "bad key" } });
        return send(this.status, this.models);
      }
      send(404, { error: { message: "no route" } });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    const port = (this.server.address() as AddressInfo).port;
    this.url = `http://127.0.0.1:${port}/v1`;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const server = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const onDisk = () => readFileSync(settingsFile, "utf8");

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "codeden-routers-"));
  settingsFile = join(dir, "settings.json");
  settings = new SettingsStore(settingsFile);
  secrets = new MemorySecretStore();
  appended = [];
  const store = {
    append: (batch: unknown[]) => void appended.push(batch),
  } as unknown as EventStore;
  router = new FakeRouter();
  await router.start();
  service = new RouterService({ settings, store, secrets, log: () => {} });
});

afterEach(async () => {
  await router.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("RouterService", () => {
  it("adds a router: key in the keychain, models discovered, nothing secret in settings", async () => {
    const view = await service.create({
      name: "FreeLLMAPI",
      baseUrl: `${router.url}/`,
      apiKey: "sk-test",
    });
    expect(view.id).toBe("freellmapi");
    expect(view.baseUrl).toBe(router.url);
    expect(view.hasApiKey).toBe(true);
    expect(view.models.map((m) => m.id)).toEqual(["gpt-6.1-sol", "claude-opus-5-5"]);
    expect(view.models[0]?.contextWindow).toBe(400000);
    expect(view.modelsError).toBeNull();
    expect(view.modelsAt).not.toBeNull();
    // The key is in the keychain only: not in settings on disk, nor in the settings event.
    expect(await secrets.get("router.freellmapi.apiKey")).toBe("sk-test");
    expect(onDisk()).toContain("freellmapi");
    expect(onDisk()).not.toContain("sk-test");
    expect(JSON.stringify(appended)).not.toContain("sk-test");
    expect(JSON.stringify(settings.get())).not.toContain("sk-test");
  });

  it("keeps a router whose endpoint refuses, with the named error and no key in it", async () => {
    const view = await service.create({
      name: "FreeLLMAPI",
      baseUrl: router.url,
      apiKey: "wrong-key",
    });
    expect(view.modelsError).toContain("HTTP 401");
    expect(view.modelsError).toContain("Check its API key");
    expect(view.modelsError).not.toContain("wrong-key");
    expect(view.models).toEqual([]);
    const result = await service.test("freellmapi");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("HTTP 401");
  });

  it("tests the connection, keeps the last models while down, and recovers", async () => {
    await service.create({ name: "Router", baseUrl: router.url, apiKey: "sk-test" });
    expect((await service.test("router")).ok).toBe(true);
    await router.stop();
    const down = await service.test("router");
    expect(down.ok).toBe(false);
    expect(down.error).toMatch(/could not be reached|refused the connection|was reset/);
    expect(down.error).toContain(router.url);
    const kept = (await service.list())[0];
    expect(kept?.models.map((m) => m.id)).toEqual(["gpt-6.1-sol", "claude-opus-5-5"]);
    expect(kept?.modelsError).toBe(down.error);
  });

  it("edits a router (a new key replaces the stored one) and removes it with its key", async () => {
    await service.create({ name: "Router", baseUrl: router.url, apiKey: "sk-test" });
    router.key = "sk-other";
    const updated = await service.update("router", { apiKey: "sk-other", name: "Renamed" });
    expect(updated.name).toBe("Renamed");
    expect(updated.id).toBe("router");
    expect(await secrets.get("router.router.apiKey")).toBe("sk-other");
    // An update without a key keeps it.
    await service.update("router", { name: "Again" });
    expect(await secrets.get("router.router.apiKey")).toBe("sk-other");
    await service.remove("router");
    expect(await secrets.get("router.router.apiKey")).toBeNull();
    expect(settings.get().providers.routers).toEqual([]);
  });

  it("lists the models the user names when discovery is not used", async () => {
    const view = await service.create({
      name: "Manual",
      baseUrl: "http://127.0.0.1:9/v1",
      models: ["a", "b"],
    });
    expect(view.models.map((m) => m.id)).toEqual(["a", "b"]);
    expect(view.modelsError).toBeNull();
  });

  it("refuses an unknown router id", async () => {
    await expect(service.test("nope")).rejects.toMatchObject({ status: 404 });
    await expect(service.update("nope", { name: "x" })).rejects.toMatchObject({ status: 404 });
    await expect(service.remove("nope")).rejects.toMatchObject({ status: 404 });
  });
});

describe("router ids and model lists", () => {
  it("makes a provider id from the name, unique and starting with a letter", () => {
    expect(routerIdFromName("FreeLLMAPI", new Set())).toBe("freellmapi");
    expect(routerIdFromName("Free LLM API", new Set())).toBe("free-llm-api");
    expect(routerIdFromName("9Router", new Set())).toBe("router-9router");
    expect(routerIdFromName("FreeLLMAPI", new Set(["freellmapi"]))).toBe("freellmapi-2");
    expect(routerIdFromName("  ", new Set())).toBe("router");
    expect(routerIdFromName("x".repeat(60), new Set())).toHaveLength(40);
  });

  it("reads an OpenAI-style list, a bare array and id strings, dropping duplicates", () => {
    expect(
      parseRouterModels({ data: [{ id: "a", name: "A", context_length: 10 }, "b", "a"] }),
    ).toEqual([{ id: "a", label: "A", contextWindow: 10 }, { id: "b" }]);
    expect(parseRouterModels([{ id: "x" }])).toEqual([{ id: "x" }]);
    expect(parseRouterModels({ data: [] })).toEqual([]);
    expect(() => parseRouterModels({ models: [] })).toThrow(/no model list/);
  });
});
