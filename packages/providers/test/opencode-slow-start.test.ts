import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ResolvedCommand } from "../src/util/exec";
import { OpenCodeSession } from "../src/opencode/session";

const fakeOpenCode: ResolvedCommand = {
  kind: "node-script",
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

let dir: string;

function options(): SessionOptions {
  return {
    sessionId: "s1",
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
  };
}

const sessions: OpenCodeSession[] = [];

function open(startTimeoutMs: number, startRetryTimeoutMs?: number) {
  const session = new OpenCodeSession(options(), {
    executable: fakeOpenCode,
    startTimeoutMs,
    ...(startRetryTimeoutMs !== undefined ? { startRetryTimeoutMs } : {}),
  });
  sessions.push(session);
  return session;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-opencode-slow-"));
  process.env.FAKE_OPENCODE_STATE = join(dir, "state.json");
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  delete process.env.FAKE_OPENCODE_STATE;
  delete process.env.FAKE_OPENCODE_MODE;
  delete process.env.FAKE_OPENCODE_START_DELAY_MS;
});

describe("slow OpenCode start-up", () => {
  // The issue: on an overloaded PC `opencode serve` takes longer than the fixed 20 s limit,
  // and the session fails instead of the start being retried with a longer limit.
  it("retries a slow start once with a longer limit instead of failing the session", async () => {
    process.env.FAKE_OPENCODE_START_DELAY_MS = "400";
    const session = open(100, 5000);
    await session.start();
    expect(session.resumeToken()).toMatch(/^ses_/);
  });

  it("still fails, and stops the process, when the retry does not bring it up", async () => {
    process.env.FAKE_OPENCODE_MODE = "hang";
    const session = open(50, 100);
    await expect(session.start()).rejects.toThrow(/opencode serve did not start within/);
  });
});
