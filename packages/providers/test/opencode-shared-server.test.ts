import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderSession } from "../src/adapter";
import { OpenCodeAdapter } from "../src/opencode/adapter";

// Issue: share OpenCode servers between sessions instead of one per session.

const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

let dir: string;
const sessions: ProviderSession[] = [];
/** The fake's lists are complete at once: settle them in milliseconds, not the product's ~1.6 s. */
const catalog = { pollMs: 10, settlePolls: 2 };

function options(sessionId: string): SessionOptions {
  return {
    sessionId,
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
  };
}

const starts = () =>
  readFileSync(process.env.FAKE_OPENCODE_LOG as string, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { kind: string; pid: number })
    .filter((entry) => entry.kind === "start");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-opencode-shared-"));
  process.env.FAKE_OPENCODE_LOG = join(dir, "requests.log");
  process.env.FAKE_OPENCODE_STATE = join(dir, "state.json");
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  delete process.env.FAKE_OPENCODE_LOG;
  delete process.env.FAKE_OPENCODE_STATE;
});

describe("OpenCode servers", () => {
  it("shares one server between sessions instead of starting one each", async () => {
    const adapter = new OpenCodeAdapter({ executable: fakeOpenCode, noGuardPlugin: true, catalog });
    sessions.push(await adapter.openSession(options("s1")));
    sessions.push(await adapter.openSession(options("s2")));
    const started = starts();
    expect(started.map((s) => s.pid)).toHaveLength(1);
  });
});
