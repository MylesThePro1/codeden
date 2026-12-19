import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseServerEndpoint } from "../src/main/remote-endpoint";
import { checkServerHealth } from "../src/main/remote-health";
import { MemoryServerSecrets, RemoteServers } from "../src/main/remote-servers";

const dirs: string[] = [];
function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "codeden-servers-"));
  dirs.push(dir);
  return join(dir, "servers.json");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const healthy = async () => ({ reachable: true, version: "0.13.2", problem: null });

function makeServers(
  file: string,
  overrides: Partial<ConstructorParameters<typeof RemoteServers>[0]> = {},
) {
  const secrets = new MemoryServerSecrets();
  let next = 0;
  const servers = new RemoteServers({
    file,
    secrets,
    health: healthy,
    now: () => new Date("2026-12-16T10:00:00.000Z"),
    id: () => `srv-${++next}`,
    ...overrides,
  });
  return { servers, secrets };
}

function endpoint(input: string) {
  const result = parseServerEndpoint(input);
  if (!result.ok) throw new Error(`${input}: ${result.problem}`);
  return result.endpoint;
}

function problem(input: string): string {
  const result = parseServerEndpoint(input);
  if (result.ok) throw new Error(`${input} was accepted`);
  return result.problem;
}

describe("server address policy", () => {
  it("accepts https anywhere and normalizes the origin", () => {
    expect(endpoint("https://Box.Tailnet.TS.net:8445/")).toEqual({
      url: "https://box.tailnet.ts.net:8445",
      host: "box.tailnet.ts.net",
      loopback: false,
      cleartext: false,
      warning: null,
    });
    expect(endpoint("https://example.com:443").url).toBe("https://example.com");
  });

  it("accepts plain http on this computer without a warning", () => {
    for (const address of ["http://127.0.0.1:4317", "http://localhost:4317", "http://[::1]:4317"]) {
      const parsed = endpoint(address);
      expect(parsed.loopback, address).toBe(true);
      expect(parsed.warning, address).toBeNull();
    }
    expect(endpoint("http://[::1]:4317").host).toBe("::1");
  });

  it("accepts plain http on a private network with a warning", () => {
    for (const address of [
      "http://192.168.1.20:4317",
      "http://10.0.0.5:4317",
      "http://172.20.1.2:4317",
      "http://100.101.102.103:4317",
      "http://my-box.local:4317",
      "http://[fd7a:115c:a1e0::1]:4317",
    ]) {
      const parsed = endpoint(address);
      expect(parsed.loopback, address).toBe(false);
      expect(parsed.warning, address).toMatch(/Plain http/);
    }
  });

  it("refuses plain http to a public address", () => {
    for (const address of ["http://example.com", "http://8.8.8.8:4317", "http://1.1.1.1"]) {
      expect(problem(address), address).toMatch(/https/);
    }
  });

  it("refuses anything that is not a bare http(s) origin", () => {
    for (const address of [
      "",
      "   ",
      "not a url",
      "ftp://example.com",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@example.com",
      "https://example.com/app",
      "https://example.com/?x=1",
      "https://example.com/#x",
      "https://example.com:0",
      "http://0.0.0.0:4317",
      "http://[::]:4317",
    ]) {
      expect(() => endpoint(address), address).toThrow();
    }
  });
});

describe("remote health check", () => {
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

  function fakeFetch(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
    return (async (input: string | URL | Request, init?: RequestInit) =>
      handler(new URL(String(input)), init)) as typeof fetch;
  }

  it("reads a CodeDen health answer", async () => {
    let seen: { url?: URL; init?: RequestInit } = {};
    const health = await checkServerHealth(
      "https://box.example.com:8445",
      fakeFetch((url, init) => {
        seen = { url, init };
        return answer(200, { ok: true, name: "codeden", version: "0.13.2", uptimeSec: 5 });
      }),
    );
    expect(health).toEqual({ reachable: true, version: "0.13.2", problem: null });
    expect(seen.url?.href).toBe("https://box.example.com:8445/api/health");
    expect(seen.init?.redirect).toBe("manual");
    expect(new Headers(seen.init?.headers).has("authorization")).toBe(false);
  });

  it("treats a non-CodeDen answer as unreachable", async () => {
    const other = await checkServerHealth(
      "https://box.example.com",
      fakeFetch(() => answer(200, { hello: "world" })),
    );
    expect(other).toMatchObject({ reachable: false, version: null });
    expect(other.problem).toMatch(/not as a CodeDen server/);
  });

  it("treats an error status, a redirect and a network failure as unreachable", async () => {
    const status = await checkServerHealth(
      "https://box.example.com",
      fakeFetch(() => answer(401, { error: "unauthorized" })),
    );
    expect(status.problem).toBe("It answered 401.");
    const redirect = await checkServerHealth(
      "https://box.example.com",
      fakeFetch(() => answer(302, null, { location: "https://elsewhere.example" })),
    );
    expect(redirect.problem).toMatch(/redirects/);
    const down = await checkServerHealth(
      "https://box.example.com",
      fakeFetch(() => {
        throw new Error("getaddrinfo ENOTFOUND box.example.com");
      }),
    );
    expect(down).toMatchObject({ reachable: false, version: null });
    expect(down.problem).toMatch(/ENOTFOUND/);
  });
});

describe("saved servers", () => {
  it("round-trips connection details through the file", async () => {
    const file = tempFile();
    const { servers } = makeServers(file);
    expect(
      await servers.add({ name: "Build box", url: "https://box.example.com:8445" }),
    ).toMatchObject({
      ok: true,
    });
    expect(await servers.add({ name: "Desk", url: "http://127.0.0.1:4317" })).toMatchObject({
      ok: true,
    });
    const reopened = new RemoteServers({ file, secrets: new MemoryServerSecrets() });
    expect(reopened.list()).toEqual([
      {
        id: "srv-1",
        name: "Build box",
        url: "https://box.example.com:8445",
        createdAt: "2026-12-16T10:00:00.000Z",
      },
      {
        id: "srv-2",
        name: "Desk",
        url: "http://127.0.0.1:4317",
        createdAt: "2026-12-16T10:00:00.000Z",
      },
    ]);
  });

  it("never writes a token into the server list", async () => {
    const file = tempFile();
    const { servers, secrets } = makeServers(file);
    const token = "a".repeat(64);
    const added = await servers.add({ name: "Desk", url: "http://127.0.0.1:4317", token });
    expect(added.ok).toBe(true);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain(token);
    expect(text).not.toMatch(/token/i);
    expect(await secrets.get("srv-1")).toBe(token);
    const state = await servers.state();
    expect(state.servers[0]?.hasToken).toBe(true);
    expect(state.secrets).toBe("memory");
  });

  it("keeps the install token off a server on another machine", async () => {
    const { servers, secrets } = makeServers(tempFile());
    const result = await servers.add({
      name: "Remote",
      url: "https://box.example.com",
      token: "b".repeat(40),
    });
    expect(result).toMatchObject({ ok: false, code: "token_not_loopback" });
    expect(servers.list()).toEqual([]);
    expect(await secrets.get("srv-1")).toBeNull();
  });

  it("refuses an unreachable server and a duplicate", async () => {
    const down = makeServers(tempFile(), {
      health: async () => ({
        reachable: false,
        version: null,
        problem: "Could not reach it: boom",
      }),
    });
    expect(await down.servers.add({ name: "A", url: "https://a.example" })).toEqual({
      ok: false,
      code: "unreachable",
      problem: "Could not reach it: boom",
    });
    expect(down.servers.list()).toEqual([]);

    const up = makeServers(tempFile());
    expect((await up.servers.add({ name: "A", url: "https://a.example" })).ok).toBe(true);
    expect(await up.servers.add({ name: "B", url: "https://a.example/" })).toMatchObject({
      ok: false,
      code: "duplicate",
    });
  });

  it("removes a server and its saved token", async () => {
    const { servers, secrets } = makeServers(tempFile());
    const added = await servers.add({
      name: "Desk",
      url: "http://127.0.0.1:4317",
      token: "c".repeat(32),
    });
    if (!added.ok) throw new Error("not saved");
    expect(await servers.remove(added.server.id)).toBe(true);
    expect(servers.list()).toEqual([]);
    expect(await secrets.get(added.server.id)).toBeNull();
    expect(await servers.remove(added.server.id)).toBe(false);
  });

  it("treats a corrupt file as empty", () => {
    const file = tempFile();
    writeFileSync(file, "{not json");
    expect(makeServers(file).servers.list()).toEqual([]);
  });

  it("hands a saved token only to a loopback target", async () => {
    const file = tempFile();
    const secrets = new MemoryServerSecrets();
    const servers = new RemoteServers({ file, secrets, health: healthy });
    const added = await servers.add({
      name: "Desk",
      url: "http://127.0.0.1:4317",
      token: "d".repeat(32),
    });
    if (!added.ok) throw new Error("not saved");
    expect((await servers.target(added.server.id))?.token).toBe("d".repeat(32));
    // A hand-edited file moves the server to another machine: the token is not handed out.
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll("http://127.0.0.1:4317", "https://box.example.com"),
    );
    const reopened = new RemoteServers({ file, secrets });
    const target = await reopened.target(added.server.id);
    expect(target?.url).toBe("https://box.example.com");
    expect(target?.token).toBeNull();
  });

  it("refreshes the health shown in the state", async () => {
    let version = "0.1.0";
    const { servers } = makeServers(tempFile(), {
      health: async () => ({ reachable: true, version, problem: null }),
    });
    await servers.add({ name: "A", url: "https://a.example" });
    version = "0.2.0";
    await servers.checkAll();
    expect((await servers.state()).servers[0]?.health).toEqual({
      reachable: true,
      version: "0.2.0",
      checkedAt: "2026-12-16T10:00:00.000Z",
    });
    servers.stop();
  });
});
