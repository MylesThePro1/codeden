import { mkdtempSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src";
import { removeTree } from "./support/remove-tree";

/**
 * What a paired device may change or run: the machine's runner and worktree settings, and
 * the actions that touch this computer, stay local (§15.1). A request through a trusted
 * origin counts as remote even though its peer is loopback, so these run on any machine.
 */
const TOKEN = "r".repeat(64);
const GOOD = "maple-river-quiet-orbit-candle";
const ORIGIN = "https://box.tail1234.ts.net:8445";
const HOST = "box.tail1234.ts.net:8445";
const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

let home: string;
let server: RunningServer;
let cookie: string;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-remote-admin-"));
  server = await startServer({
    port: 0,
    dataDir: home,
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
  });
  // Changing a provider role retires its session; nothing here is about that.
  vi.spyOn(server.services.orchestration.roles, "applyProviderSettings").mockResolvedValue(
    undefined,
  );
  await local("POST", "/network/password", { password: GOOD });
  await local("POST", "/network/origins", { url: ORIGIN });
  await local("PUT", "/network", { enabled: true, loopbackOnly: true });
  const signIn = await remote(
    "POST",
    "/auth/sign-in",
    { password: GOOD },
    {
      origin: ORIGIN,
      "x-forwarded-for": "100.64.0.7",
      "user-agent": "Mozilla/5.0 (iPhone)",
    },
  );
  expect(signIn.status).toBe(200);
  cookie = (signIn.setCookie[0] ?? "").split(";")[0] as string;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  await removeTree(home);
});

async function local(method: string, path: string, body?: unknown) {
  const res = await fetch(`${server.url}/api${path}`, {
    method,
    headers: auth,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: async () => (await res.json()) as unknown };
}

/** A request from a paired device, through the trusted origin as the proxy forwards it. */
function remote(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; setCookie: string[] }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: server.port,
        path: `/api${path}`,
        method,
        headers: {
          host: HOST,
          "content-type": "application/json",
          ...(cookie ? { cookie } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: text,
            setCookie: res.headers["set-cookie"] ?? [],
          }),
        );
      },
    );
    req.once("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

describe("machine-only settings and actions from a paired device", () => {
  const machineSettings: [string, unknown][] = [
    ["remoteOnly", "docker"],
    ["factoryBoxBackups", true],
    ["cleanup", false],
    ["afterDays", 5],
    ["retireBranches", true],
  ];

  it("can't change private-runner, cleanup or branch settings", async () => {
    for (const [key, value] of machineSettings) {
      const res = await remote("PATCH", "/settings", { worktrees: { [key]: value } });
      expect(res.status, key).toBe(403);
      expect(JSON.parse(res.body)).toMatchObject({ error: { code: "forbidden" } });
    }
  });

  it("can save those settings unchanged, and this computer can change them", async () => {
    const changed: Record<string, unknown> = {};
    for (const [key, value] of machineSettings) changed[key] = value;
    expect((await local("PATCH", "/settings", { worktrees: changed })).status).toBe(200);
    // A form that carries the current values saves as before.
    expect((await remote("PATCH", "/settings", { worktrees: changed })).status).toBe(200);
    // The same form with one value changed is refused again.
    const mixed = await remote("PATCH", "/settings", {
      worktrees: { ...changed, afterDays: 9 },
    });
    expect(mixed.status).toBe(403);
  });

  it("can't change the factory app preview settings", async () => {
    const factorySettings = { appPreview: true, checkoutFollows: true };
    for (const [key, value] of Object.entries(factorySettings)) {
      const res = await remote("PATCH", "/settings", { factory: { [key]: value } });
      expect(res.status, key).toBe(403);
      expect(JSON.parse(res.body)).toMatchObject({ error: { code: "forbidden" } });
    }
    expect((await local("PATCH", "/settings", { factory: factorySettings })).status).toBe(200);
    // A form that carries the current values saves as before.
    expect((await remote("PATCH", "/settings", { factory: factorySettings })).status).toBe(200);
    expect(
      (await remote("PATCH", "/settings", { factory: { ...factorySettings, appPreview: false } }))
        .status,
    ).toBe(403);
  });

  it("can't run workspace storage actions", async () => {
    const act = vi
      .spyOn(server.services.worktreeCleanup.storage, "act")
      .mockResolvedValue({ ok: true, message: "done" });
    for (const action of ["pause", "wake", "backup-box", "retire"] as const) {
      const res = await remote("POST", "/execution/storage", { sessionId: "ses_1", action });
      expect(res.status, action).toBe(403);
    }
    expect(act).not.toHaveBeenCalled();
    expect(
      (await local("POST", "/execution/storage", { sessionId: "ses_1", action: "pause" })).status,
    ).toBe(200);
    expect(act).toHaveBeenCalledTimes(1);
  });

  it("can't install agent CLI updates", async () => {
    const install = vi.spyOn(server.services.cliUpdates, "install").mockResolvedValue({
      enabled: true,
      checkedAt: null,
      tools: [],
    });
    const request = {
      id: "claude",
      current: "1.0.0",
      executablePath: "/usr/local/bin/claude",
      latest: "1.0.1",
    };
    const res = await remote("POST", "/setup/cli-updates", request);
    expect(res.status).toBe(403);
    expect(install).not.toHaveBeenCalled();
    expect((await local("POST", "/setup/cli-updates", request)).status).toBe(200);
    expect(install).toHaveBeenCalledTimes(1);
  });
});
