import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpAgentSetting, SessionOptions } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { GenericAcpAdapter } from "../src/acp/generic";
import { probeAcpAgent } from "../src/acp/probe";
import type { ProviderSession } from "../src/adapter";
import { validateEventStream } from "../src/replay/validate";
import { chunk, Reader, type Step } from "./support/fake-acp";
import { readJsonLines } from "./support/json-lines";

const fakeAgent = join(import.meta.dirname, "fixtures", "fake-acp", "agent.mjs");

const agent: AcpAgentSetting = {
  id: "gemini",
  label: "Gemini CLI",
  // Spawned the way a real CLI is: an executable plus the script and the ACP subcommand.
  command: process.execPath,
  args: [fakeAgent, "acp"],
  envKeys: [],
};

const sessions: ProviderSession[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A scripted agent run in a temporary folder: its log and the session options that reach it. */
function setup(script: Step[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codeden-generic-acp-"));
  dirs.push(dir);
  const scriptFile = join(dir, "script.json");
  writeFileSync(scriptFile, JSON.stringify(script));
  const log = join(dir, "acp.log");
  const options: SessionOptions = {
    sessionId: "s1",
    role: "agent",
    cwd: dir,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
    env: { FAKE_ACP_LOG: log, FAKE_ACP_SCRIPT: scriptFile, ...env },
  };
  return { dir, log, options };
}

describe("generic ACP agent", () => {
  it("opens a session, runs a turn and reports only what the handshake negotiates", async () => {
    const { log, options } = setup([chunk("Let me check."), chunk("Done.")]);
    const adapter = new GenericAcpAdapter(agent, { env: options.env });

    const status = await adapter.detect();
    expect(status).toMatchObject({ providerId: "gemini", installed: true, supported: true });
    expect(status.issues).toEqual([]);
    const caps = adapter.capabilities();
    // What the ACP handshake reports:
    expect(caps).toMatchObject({
      resume: true,
      resumable: true,
      images: true,
      mcp: true,
      backgroundShell: true,
      interrupt: true,
      approvals: true,
      liveAutonomy: true,
    });
    // And nothing it doesn't: no simulated plan mode, questions, effort, fork or read-only.
    expect(caps).toMatchObject({
      steer: false,
      planMode: false,
      userQuestions: false,
      reasoningEffort: false,
      fork: false,
      rollback: false,
      subagents: false,
      readOnly: false,
      skills: false,
    });

    const session = await adapter.openSession(options);
    sessions.push(session);
    const reader = new Reader(session);
    const events = await reader.turn("Hi");
    expect(events.some((e) => e.type === "turn.completed")).toBe(true);
    expect(session.resumeToken()).toBe("sess-1");
    // The agent's own mode stands: a generic agent's mode ids are unknown, so none is set.
    expect(
      readJsonLines<{ method: string }>(log).filter((m) => m.method === "session/set_mode"),
    ).toEqual([]);
    expect(adapter.models().map((m) => [m.id, m.label])).toEqual([
      ["default", "Default"],
      ["auto", "Auto (auto)"],
      ["gpt-5", "GPT-5 (gpt-5)"],
      ["sonnet-4.5", "Claude 4.5 Sonnet (sonnet-4.5)"],
    ]);
    expect(validateEventStream(reader.all)).toEqual([]);
  }, 30_000);

  it("names a failed probe: not installed, crashed, protocol mismatch, timeout", async () => {
    const missing = await probeAcpAgent({
      command: "codeden-no-such-agent-xyz",
      args: [],
      label: "Missing",
    });
    expect(missing.error?.code).toBe("not_installed");

    const crashed = await probeAcpAgent({
      command: process.execPath,
      args: [fakeAgent, "nope"],
      label: "Bad args",
    });
    expect(crashed.error?.code).toBe("crashed");

    const mismatch = await probeAcpAgent({
      command: process.execPath,
      args: [fakeAgent, "acp"],
      label: "Old",
      env: { FAKE_ACP_PROTOCOL: "2" },
    });
    expect(mismatch.error?.code).toBe("protocol_mismatch");
    expect(mismatch.error?.message).toMatch(/ACP version 2/);

    const timeout = await probeAcpAgent({
      command: process.execPath,
      args: [fakeAgent, "acp"],
      label: "Slow",
      env: { FAKE_ACP_HOLD: "initialize", FAKE_ACP_GATE: join(tmpdir(), randomUUID()) },
      timeoutMs: 300,
    });
    expect(timeout.error?.code).toBe("timeout");
  }, 30_000);

  it("surfaces a missing command as not installed in detection, not a crash", async () => {
    const adapter = new GenericAcpAdapter({
      ...agent,
      id: "ghost",
      command: "codeden-no-such-agent-xyz",
    });
    const status = await adapter.detect();
    expect(status.installed).toBe(false);
    expect(status.issues).toMatchObject([{ code: "not_installed" }]);
  });
});
