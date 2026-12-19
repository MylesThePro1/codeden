import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AcpAgentSetting } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningRunner, startRunner } from "../src";
import { removeDir, TestServer, tempDir } from "./helpers";

// The shared scripted ACP agent (packages/providers/test/fixtures/fake-acp).
const fakeAgent = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "packages",
  "providers",
  "test",
  "fixtures",
  "fake-acp",
  "agent.mjs",
);

let home: string;
let runner: RunningRunner;
let server: TestServer;

beforeEach(async () => {
  home = tempDir("codeden-acp-agent-");
  runner = await startRunner({ home });
  server = await TestServer.attach(runner);
});
afterEach(async () => {
  await server.close();
  await runner.close();
  removeDir(home);
});

const agent: AcpAgentSetting = {
  id: "gemini",
  label: "Gemini CLI",
  command: process.execPath,
  args: [fakeAgent, "acp"],
  envKeys: [],
};

describe("user ACP agents", () => {
  it("registers a configured agent, detects it, runs a turn and removes it", async () => {
    await server.request({ name: "runner.configure", mcpUpstreamUrl: null, acpAgents: [agent] });
    await server.waitFor(
      (m) => m.type === "providers" && m.providers.some((p) => p.id === "gemini"),
    );

    const detected = await server.request({ name: "provider.detect", providerId: "gemini" });
    expect(detected.statuses[0]).toMatchObject({ providerId: "gemini", installed: true });
    expect(detected.statuses[0]?.issues).toEqual([]);

    const script = join(home, "script.json");
    writeFileSync(
      script,
      JSON.stringify([
        {
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi " } },
        },
        {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "there" },
          },
        },
      ]),
    );
    await server.request({
      name: "session.start",
      sessionId: "s-acp",
      providerId: "gemini",
      options: {
        sessionId: "s-acp",
        role: "agent",
        cwd: home,
        autonomy: "auto",
        mcpServers: [],
        additionalDirectories: [],
        planMode: false,
        env: { FAKE_ACP_LOG: join(home, "acp.log"), FAKE_ACP_SCRIPT: script },
      },
      input: { text: "hello", attachments: [] },
    });
    await server.waitFor(
      (m) =>
        m.type === "event" &&
        m.event.kind === "agent" &&
        m.event.sessionId === "s-acp" &&
        m.event.event.type === "turn.completed",
      20_000,
    );
    const texts = server
      .events()
      .flatMap((m) =>
        m.event.kind === "agent" &&
        m.event.sessionId === "s-acp" &&
        m.event.event.type === "item.completed" &&
        m.event.event.item.kind === "assistant_message"
          ? [m.event.event.item.text]
          : [],
      );
    expect(texts.join("")).toBe("Hi there");
    // The session reported its models, so the provider's list is no longer the fallback.
    await server.waitFor(
      (m) =>
        m.type === "providers" &&
        m.providers.some((p) => p.id === "gemini" && p.models.some((x) => x.id === "gpt-5")),
    );
    await server.request({ name: "session.stop", sessionId: "s-acp" });

    await server.request({ name: "runner.configure", mcpUpstreamUrl: null, acpAgents: [] });
    await server.waitFor(
      (m) => m.type === "providers" && !m.providers.some((p) => p.id === "gemini"),
    );
  }, 60_000);
});
