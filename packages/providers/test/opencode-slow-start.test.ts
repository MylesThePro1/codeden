import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenCodeServer } from "../src/opencode/server";

/**
 * Starting `opencode serve` on an overloaded machine takes longer than the usual limit (#5).
 * The first limit running out gives the same process one longer wait instead of failing the
 * session; a server that never answers still fails, after both.
 */
const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

let dir: string;
const servers: OpenCodeServer[] = [];
const logFile = () => join(dir, "requests.log");
const starts = () =>
  existsSync(logFile())
    ? readFileSync(logFile(), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { kind: string; pid: number })
        .filter((entry) => entry.kind === "start")
    : [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-opencode-slow-"));
  vi.stubEnv("FAKE_OPENCODE_LOG", logFile());
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  vi.unstubAllEnvs();
});

describe("slow OpenCode start-up", () => {
  it("retries a slow start once with a longer limit instead of failing the session", async () => {
    vi.stubEnv("FAKE_OPENCODE_URL_DELAY_MS", "400");
    const server = await OpenCodeServer.start(fakeOpenCode, {
      cwd: dir,
      startTimeoutMs: 100,
      startRetryTimeoutMs: 5_000,
    });
    servers.push(server);
    // One process was given more time: no second server was started.
    expect(starts()).toHaveLength(1);
    expect(server.exited).toBe(false);
  });

  it("still fails a server that never answers, after both limits", async () => {
    vi.stubEnv("FAKE_OPENCODE_MODE", "hang");
    const started = Date.now();
    await expect(
      OpenCodeServer.start(fakeOpenCode, {
        cwd: dir,
        startTimeoutMs: 100,
        startRetryTimeoutMs: 200,
      }),
    ).rejects.toThrow(/did not start within 100ms, then 200ms more/);
    expect(Date.now() - started).toBeLessThan(5_000);
    // The child was stopped, not left running (it logs when its stdin closes, then exits).
    const deadline = Date.now() + 3_000;
    const closed = () =>
      existsSync(logFile()) &&
      readFileSync(logFile(), "utf8")
        .trim()
        .split("\n")
        .some((line) => (JSON.parse(line) as { kind: string }).kind === "stdin-closed");
    while (!closed() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(closed()).toBe(true);
  });
});
