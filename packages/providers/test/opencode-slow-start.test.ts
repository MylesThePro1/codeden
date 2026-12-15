import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  OPENCODE_START_TIMEOUT_MS,
  OpenCodeServer,
  slowStartTimeout,
} from "../src/opencode/server";

const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

const cwd = join(import.meta.dirname, "fixtures");

describe("slow OpenCode start-up", () => {
  it("retries a slow start once with a longer limit instead of failing the session", async () => {
    const server = await OpenCodeServer.start(fakeOpenCode, {
      cwd,
      env: { FAKE_OPENCODE_START_DELAY_MS: "400" },
      startTimeoutMs: 100,
      slowStartTimeoutMs: 5_000,
    });
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await server.close();
  });

  it("fails after the retry when the server never prints its URL", async () => {
    const started = Date.now();
    await expect(
      OpenCodeServer.start(fakeOpenCode, {
        cwd,
        env: { FAKE_OPENCODE_MODE: "hang" },
        startTimeoutMs: 100,
        slowStartTimeoutMs: 200,
      }),
    ).rejects.toThrow(/did not start within 100ms, then 200ms/);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("does not retry a start that was aborted", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    const started = Date.now();
    await expect(
      OpenCodeServer.start(fakeOpenCode, {
        cwd,
        env: { FAKE_OPENCODE_MODE: "hang" },
        startTimeoutMs: 100,
        slowStartTimeoutMs: 5_000,
        signal: abort.signal,
      }),
    ).rejects.toThrow(/Aborted/);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("does not retry a server that exits during start-up", async () => {
    const started = Date.now();
    await expect(
      OpenCodeServer.start(
        { kind: "node-script", path: process.execPath, script: join(cwd, "missing.mjs") },
        { cwd, startTimeoutMs: 100, slowStartTimeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/exited during start-up|Could not start opencode/);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("gives the retry more time than the first attempt", () => {
    expect(slowStartTimeout(OPENCODE_START_TIMEOUT_MS)).toBeGreaterThan(OPENCODE_START_TIMEOUT_MS);
    expect(slowStartTimeout(10)).toBeGreaterThanOrEqual(1_000);
  });
});
