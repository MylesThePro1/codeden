import { ACP_REGISTRY_LIMITS } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearAcpRegistryCache,
  fetchAcpRegistry,
  parseAcpRegistry,
} from "../src/services/providers/acp-registry";

const fixture = {
  version: "1.0.0",
  agents: [
    {
      id: "auggie",
      name: "Auggie CLI",
      version: "1.3.1",
      description: "An agent",
      license: "proprietary",
      distribution: { npx: { package: "@augmentcode/auggie@1.3.1", args: ["--acp"] } },
    },
    {
      id: "amp-acp",
      name: "Amp",
      version: "0.15.0",
      description: "ACP wrapper",
      license: "Apache-2.0",
      distribution: {
        binary: {
          "linux-x86_64": { archive: "https://x/amp.tar.gz", cmd: "./amp-acp", args: ["serve"] },
          "windows-x86_64": { archive: "https://x/amp.zip", cmd: "amp-acp.exe" },
        },
      },
    },
    {
      id: "remote-only",
      name: "Other platform",
      version: "1.0.0",
      distribution: { binary: { "darwin-aarch64": { archive: "https://x/a.zip", cmd: "./a" } } },
    },
    { id: "Bad Id", name: "Bad", version: "1.0.0", distribution: { npx: { package: "x" } } },
    { id: "missing-name", version: "1.0.0", distribution: { npx: { package: "x" } } },
    {
      id: "missing-dist",
      name: "No distribution",
      version: "1.0.0",
    },
    {
      id: "empty-npx",
      name: "Empty package",
      version: "1.0.0",
      distribution: { npx: { package: "" } },
    },
    { id: "auto", name: "Auto", version: "1.0.0", distribution: { npx: { package: "x" } } },
    { id: "auggie", name: "Duplicate", version: "9.9.9", distribution: { npx: { package: "y" } } },
  ],
};

afterEach(() => clearAcpRegistryCache());

describe("parseAcpRegistry", () => {
  it("normalizes npx and platform binary entries and skips invalid ones", () => {
    const agents = parseAcpRegistry(fixture, "linux-x86_64");
    expect(agents.map((a) => a.id)).toEqual(["auggie", "amp-acp"]);
    expect(agents[0]).toEqual({
      id: "auggie",
      name: "Auggie CLI",
      version: "1.3.1",
      description: "An agent",
      license: "proprietary",
      distribution: "npx",
      command: "npx",
      args: ["-y", "@augmentcode/auggie@1.3.1", "--acp"],
    });
    expect(agents[1]).toMatchObject({
      id: "amp-acp",
      distribution: "binary",
      command: "./amp-acp",
      args: ["serve"],
    });
  });

  it("picks the binary for the given platform and skips entries without one", () => {
    const agents = parseAcpRegistry(fixture, "windows-x86_64");
    expect(agents.map((a) => a.id)).toEqual(["auggie", "amp-acp"]);
    expect(agents[1]).toMatchObject({ command: "amp-acp.exe", args: [] });
    expect(parseAcpRegistry(fixture, "darwin-x86_64").map((a) => a.id)).toEqual(["auggie"]);
  });

  it("refuses a document that isn't the registry", () => {
    expect(() => parseAcpRegistry({ nope: true })).toThrow();
  });
});

describe("fetchAcpRegistry", () => {
  it("reads the registry over the bounded fetch, then serves it from cache", async () => {
    let calls = 0;
    const fetch = (async (url: string | URL) => {
      calls++;
      expect(String(url)).toBe(ACP_REGISTRY_LIMITS.url);
      return new Response(JSON.stringify(fixture), {
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;
    let now = 1000;
    const first = await fetchAcpRegistry({ fetch, now: () => now, platform: "linux-x86_64" });
    expect(first.agents.map((a) => a.id)).toEqual(["auggie", "amp-acp"]);
    now += ACP_REGISTRY_LIMITS.cacheMs + 1;
    await fetchAcpRegistry({ fetch, now: () => now, platform: "linux-x86_64" });
    expect(calls).toBe(2);
  });

  it("fails with a clear error when the registry refuses or answers an error", async () => {
    const fetch = (async () => new Response("no", { status: 503 })) as typeof globalThis.fetch;
    await expect(fetchAcpRegistry({ fetch, platform: "linux-x86_64" })).rejects.toThrow(/503/);
  });

  it("refuses a redirect that leaves https", async () => {
    const fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://example.com/registry.json" },
      })) as typeof globalThis.fetch;
    await expect(fetchAcpRegistry({ fetch, platform: "linux-x86_64" })).rejects.toThrow(/https/);
  });
});
