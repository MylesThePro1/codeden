import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretsStatus } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { removeTree } from "./support/remove-tree";

const TOKEN = "a".repeat(64);
let home: string;
let server: RunningServer;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-acp-settings-"));
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
  });
});
afterEach(async () => {
  await server.close();
  await removeTree(home);
});

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: () => JSON.parse(text) as unknown };
};

const agent = {
  id: "gemini",
  label: "Gemini CLI",
  command: "gemini",
  args: ["--experimental-acp"],
  envKeys: ["GEMINI_API_KEY"],
};

describe("ACP agent settings and secrets", () => {
  it("keeps only env var names in settings, and their values in the keychain", async () => {
    const saved = await call("PATCH", "/settings", { providers: { acpAgents: [agent] } });
    expect(saved.status).toBe(200);

    // Every env var of every registered agent is listed, set or not.
    const before = SecretsStatus.parse((await call("GET", "/secrets")).json());
    expect(before.acpKeys).toEqual([{ key: "acp.gemini.GEMINI_API_KEY", set: false }]);

    const value = "sk-never-written-down-12345";
    expect((await call("PUT", "/secrets/acp.gemini.GEMINI_API_KEY", { value })).status).toBe(200);
    const after = SecretsStatus.parse((await call("GET", "/secrets")).json());
    expect(after.acpKeys).toEqual([{ key: "acp.gemini.GEMINI_API_KEY", set: true }]);

    // The settings file has the name, never the value.
    const file = readFileSync(server.paths.settings, "utf8");
    expect(file).toContain("GEMINI_API_KEY");
    expect(file).not.toContain(value);
  });

  it("refuses a keychain entry for an agent or env var that isn't registered", async () => {
    expect((await call("PUT", "/secrets/acp.ghost.API_KEY", { value: "x" })).status).toBe(400);
    await call("PATCH", "/settings", { providers: { acpAgents: [agent] } });
    expect((await call("PUT", "/secrets/acp.gemini.OTHER_KEY", { value: "x" })).status).toBe(400);
  });

  it("rejects duplicate agent ids and malformed agents", async () => {
    expect(
      (await call("PATCH", "/settings", { providers: { acpAgents: [agent, agent] } })).status,
    ).toBe(400);
    expect(
      (
        await call("PATCH", "/settings", {
          providers: { acpAgents: [{ ...agent, command: " " }] },
        })
      ).status,
    ).toBe(400);
  });
});
