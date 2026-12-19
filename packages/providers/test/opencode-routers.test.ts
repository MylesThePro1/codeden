import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RouterRuntime, SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OpenCodeAdapter } from "../src/opencode/adapter";
import {
  ROUTER_PROVIDER_KEY,
  routerProviderConfig,
  routerUnavailability,
} from "../src/opencode/routers";

// Routers: OpenAI-compatible endpoints configured as OpenCode custom providers. Everything
// runs against the scripted fake `opencode`; no real router is called.

const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

const FREELM: RouterRuntime = {
  id: "freellmapi",
  name: "FreeLLMAPI",
  baseUrl: "https://freellmapi.example/v1",
  apiKey: "sk-router-secret",
  models: [{ id: "gpt-6.1-sol" }, { id: "claude-opus-5-5", contextWindow: 200000 }],
  modelsAt: "2026-12-16T10:00:00.000Z",
  modelsError: null,
};

let root: string;
let worktree: string;

function adapter() {
  return new OpenCodeAdapter({
    executable: fakeOpenCode,
    noGuardPlugin: true,
    catalog: { pollMs: 10, settlePolls: 2 },
  });
}

type Start = { kind: string; config?: Record<string, unknown> };
const starts = (): Start[] =>
  existsSync(join(root, "requests.log"))
    ? readFileSync(join(root, "requests.log"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Start)
        .filter((entry) => entry.kind === "start")
    : [];

const configProvider = (start: Start | undefined) =>
  (start?.config as { provider?: Record<string, Record<string, unknown>> } | undefined)?.provider;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codeden-oc-routers-"));
  worktree = join(root, "worktree");
  mkdirSync(worktree);
  process.env.FAKE_OPENCODE_LOG = join(root, "requests.log");
  process.env.FAKE_OPENCODE_STATE = join(root, "state.json");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  delete process.env.FAKE_OPENCODE_LOG;
  delete process.env.FAKE_OPENCODE_STATE;
});

describe("router provider config", () => {
  it("configures each router as an OpenAI-compatible OpenCode provider", () => {
    const config = routerProviderConfig([FREELM]);
    expect(config[ROUTER_PROVIDER_KEY]).toEqual({
      freellmapi: {
        name: "FreeLLMAPI",
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: "https://freellmapi.example/v1", apiKey: "sk-router-secret" },
        models: {
          "gpt-6.1-sol": { name: "freellmapi/gpt-6.1-sol" },
          "claude-opus-5-5": {
            name: "freellmapi/claude-opus-5-5",
            limit: { context: 200000 },
          },
        },
      },
    });
    // No routers: nothing added to the user's config.
    expect(routerProviderConfig([])).toEqual({});
    // A local router with no key gets no apiKey field.
    expect(
      routerProviderConfig([
        {
          id: "local",
          name: "Local",
          baseUrl: "http://127.0.0.1:1234/v1",
          models: [],
          modelsAt: null,
          modelsError: null,
        },
      ])[ROUTER_PROVIDER_KEY] as Record<string, { options: Record<string, unknown> }>,
    ).toMatchObject({ local: { options: { baseURL: "http://127.0.0.1:1234/v1" } } });
  });

  it("marks only a router whose last discovery failed as unavailable", () => {
    const down: RouterRuntime = {
      ...FREELM,
      id: "router-9router",
      name: "9Router",
      modelsError: "The router refused the connection (http://127.0.0.1:9/v1)",
    };
    expect(routerUnavailability([FREELM, down])).toEqual({
      "router-9router": {
        reason: "9Router: The router refused the connection (http://127.0.0.1:9/v1)",
      },
    });
    expect(routerUnavailability([FREELM])).toEqual({});
  });
});

describe("OpenCode adapter with routers", () => {
  it("lists a router's models as full ids, and passes the endpoint and key to OpenCode", async () => {
    const a = adapter();
    a.configureRouters([FREELM]);
    await a.refreshModels();
    const ids = a.models().map((m) => m.id);
    expect(ids).toContain("freellmapi/gpt-6.1-sol");
    expect(ids).toContain("freellmapi/claude-opus-5-5");
    const model = a.models().find((m) => m.id === "freellmapi/gpt-6.1-sol");
    // The owner rule: router models show their full provider/model id.
    expect(model?.label).toBe("freellmapi/gpt-6.1-sol");
    expect(model?.description).toBe("FreeLLMAPI");
    const provider = configProvider(starts().at(-1));
    expect(provider?.freellmapi).toMatchObject({
      options: { baseURL: "https://freellmapi.example/v1", apiKey: "sk-router-secret" },
    });
  });

  it("marks a down router's models unavailable with its named error (#61)", async () => {
    const a = adapter();
    a.configureRouters([
      {
        ...FREELM,
        modelsError: "The router refused the connection (https://freellmapi.example/v1)",
      },
    ]);
    await a.refreshModels();
    const model = a.models().find((m) => m.id === "freellmapi/gpt-6.1-sol");
    expect(model?.unavailable).toEqual({
      reason: "FreeLLMAPI: The router refused the connection (https://freellmapi.example/v1)",
    });
  });

  it("gives a session's OpenCode server the same router config", async () => {
    const a = adapter();
    a.configureRouters([FREELM]);
    const options: SessionOptions = {
      sessionId: "s1",
      role: "agent",
      cwd: worktree,
      autonomy: "auto",
      mcpServers: [],
      additionalDirectories: [],
      planMode: false,
    };
    const session = await a.openSession(options);
    try {
      const provider = configProvider(starts().at(-1));
      expect(provider?.freellmapi).toMatchObject({
        name: "FreeLLMAPI",
        options: { baseURL: "https://freellmapi.example/v1", apiKey: "sk-router-secret" },
      });
    } finally {
      await session.close();
    }
  });

  it("clears the routers again when the server sends none", { timeout: 60_000 }, async () => {
    const a = adapter();
    a.configureRouters([FREELM]);
    await a.refreshModels();
    expect(a.models().map((m) => m.id)).toContain("freellmapi/gpt-6.1-sol");
    a.configureRouters([]);
    await a.refreshModels();
    expect(a.models().map((m) => m.id)).not.toContain("freellmapi/gpt-6.1-sol");
    expect(configProvider(starts().at(-1))).toBeUndefined();
  });
});
