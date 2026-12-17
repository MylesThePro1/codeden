import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_RUN_NOTICE, BackgroundRunData } from "@codeden/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BackgroundCommands } from "../src/services/sessions/background-commands";
import { type Harness, startHarness, waitUntil } from "./support/harness";

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h?.close();
});

/** An MCP client for a session, talking to the runner's local proxy as agents do (§4.4). */
async function connect(sessionId: string): Promise<Client> {
  const url = h.server.runner?.mcpProxyUrl;
  if (!url) throw new Error("no proxy url");
  const token = h.server.services.mcpTokens.mint({
    role: "agent",
    sessionId,
    projectId: h.projectId,
  });
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as Array<{ type: string; text: string }>)[0]?.text ?? "";

/** The snapshot items of a session (notice cards, the wake message, the agent's reply). */
async function snapshotItems(sessionId: string) {
  const snap = (await h.api("GET", `/sessions/${sessionId}/snapshot`)).body as {
    items: Array<{ item: Record<string, unknown> }>;
  };
  return snap.items.map((i) => i.item);
}

/** The background completion card of a command in the session's transcript. */
async function bgCard(sessionId: string, commandId: string) {
  const items = await snapshotItems(sessionId);
  const item = items.find(
    (i) => i["code"] === BACKGROUND_RUN_NOTICE && i["id"] === `background-${commandId}`,
  );
  return item ? { item, data: BackgroundRunData.parse(item["data"]) } : undefined;
}

const alive = (pid: number | undefined): boolean => {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Write a script into the session's folder and the shell command that runs it with this node. */
function scriptIn(sessionId: string, name: string, body: string): string {
  const cwd = h.server.services.sessionRepo.get(sessionId).cwd;
  writeFileSync(join(cwd, name), body);
  return `"${process.execPath}" ${name}`;
}

describe("background commands (#86)", () => {
  it("a sleeper started by run_background completes after the turn ends and wakes the session", async () => {
    const sessionId = await h.startFakeSession("build the thing");
    const client = await connect(sessionId);
    // The turn that started the session has ended; the command outlives it.
    const command = scriptIn(
      sessionId,
      "sleeper.mjs",
      `setTimeout(() => console.log("slept-done"), 1500);`,
    );
    const started = await client.callTool({
      name: "run_background",
      arguments: { command, label: "sleeper" },
    });
    expect(started.isError).toBeFalsy();
    const match = /bg-[0-9a-f-]{36}/.exec(text(started));
    expect(match).toBeTruthy();
    const commandId = match?.[0] as string;
    expect(text(started)).toMatch(/keeps running after this turn/);
    await client.close();

    // Polling mid-flight (friendlier than waiting blind) says it runs.
    const poll = await h.server.services.backgrounds.poll(sessionId, commandId);
    expect(poll.state).toBe("running");

    // Completion notice: the card in the transcript the turn belonged to…
    await waitUntil(async () => ((await bgCard(sessionId, commandId)) ? true : undefined));
    const card = await bgCard(sessionId, commandId);
    expect(card?.item["status"]).toBe("completed");
    expect(card?.item["message"]).toMatch(/Background command `sleeper` completed \(exit 0\)/);
    expect(card?.data.command).toMatchObject({
      id: commandId,
      state: "completed",
      exitCode: 0,
      label: "sleeper",
    });
    expect(card?.data.command.outputTail).toContain("slept-done");

    // …and the wake: a codeden message starts a new turn, which the Fake provider echoes.
    await waitUntil(async () => {
      const items = await snapshotItems(sessionId);
      return items.some(
        (i) =>
          i["kind"] === "user_message" &&
          ((i["input"] as { text?: string })?.text ?? "").includes(
            "Your background command `sleeper` completed",
          ),
      )
        ? true
        : undefined;
    });
    await waitUntil(async () =>
      (await h.detail(sessionId)).session.status === "idle" ? true : undefined,
    );
  });

  it("the full log is an artifact when the output outgrows the transcript tail", async () => {
    const sessionId = await h.startFakeSession("loud build");
    const client = await connect(sessionId);
    const command = scriptIn(
      sessionId,
      "loud.mjs",
      `console.log("x".repeat(6000)); console.log("loud-end-marker");`,
    );
    const started = await client.callTool({
      name: "run_background",
      arguments: { command, label: "loud" },
    });
    const commandId = /bg-[0-9a-f-]{36}/.exec(text(started))?.[0] as string;
    await client.close();

    await waitUntil(async () => ((await bgCard(sessionId, commandId)) ? true : undefined));
    const card = await bgCard(sessionId, commandId);
    const outputRef = card?.data.command.outputRef;
    expect(outputRef).toBeTruthy();
    expect(card?.data.command.outputTail.length).toBeLessThanOrEqual(4_000);
    expect(card?.data.command.outputTruncated).toBe(true);
    const artifact = h.server.services.artifacts.get(outputRef as string);
    const log = readFileSync(h.server.services.artifacts.filePath(artifact), "utf8");
    expect(log).toContain("loud-end-marker");
    expect(log.length).toBeGreaterThan(6_000);
  });

  it("a third concurrent command is refused naming the cap, and stopping the session kills the trees", async () => {
    const sessionId = await h.startFakeSession("two builds and one too many");
    const client = await connect(sessionId);
    const sleeper = scriptIn(sessionId, "long.mjs", `setTimeout(() => {}, 60000);`);
    const ids: string[] = [];
    for (const label of ["one", "two"]) {
      const started = await client.callTool({
        name: "run_background",
        arguments: { command: sleeper, label },
      });
      expect(started.isError).toBeFalsy();
      ids.push(/bg-[0-9a-f-]{36}/.exec(text(started))?.[0] as string);
    }
    expect(h.server.services.backgrounds.running(sessionId)).toBe(2);

    const refused = await client.callTool({
      name: "run_background",
      arguments: { command: sleeper, label: "three" },
    });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/at most 2 concurrent per session/);
    await client.close();

    const pids: number[] = [];
    for (const id of ids) {
      const polled = await h.server.services.backgrounds.poll(sessionId, id);
      expect(polled.state).toBe("running");
      pids.push(polled.pid as number);
      expect(alive(polled.pid)).toBe(true);
    }

    // Session stop kills its background trees explicitly: no surviving pid.
    await h.api("POST", `/sessions/${sessionId}/stop`);
    await waitUntil(() => (pids.every((pid) => !alive(pid)) ? true : undefined));
  });

  it("background_stop kills the tree and sends no wake", async () => {
    const sessionId = await h.startFakeSession("stop it yourself");
    const client = await connect(sessionId);
    const sleeper = scriptIn(sessionId, "long2.mjs", `setTimeout(() => {}, 60000);`);
    const started = await client.callTool({
      name: "run_background",
      arguments: { command: sleeper, label: "doomed" },
    });
    const commandId = /bg-[0-9a-f-]{36}/.exec(text(started))?.[0] as string;

    const stopped = await client.callTool({
      name: "background_stop",
      arguments: { commandId },
    });
    expect(stopped.isError).toBeFalsy();
    expect(text(stopped)).toMatch(/state stopped/);
    await client.close();

    await waitUntil(async () => ((await bgCard(sessionId, commandId)) ? true : undefined));
    expect((await bgCard(sessionId, commandId))?.data.command.state).toBe("stopped");
    // No wake turn follows a stop the agent asked for itself.
    await new Promise((r) => setTimeout(r, 500));
    const items = await snapshotItems(sessionId);
    expect(
      items.some(
        (i) =>
          i["kind"] === "user_message" &&
          ((i["input"] as { text?: string })?.text ?? "").includes("background command `doomed`"),
      ),
    ).toBe(false);
  });
});

describe("the concurrent cap (#86, performance mode #8)", () => {
  const service = (busy: boolean) =>
    new BackgroundCommands({
      store: { subscribe: () => () => undefined } as never,
      repo: {} as never,
      project: () => undefined,
      runnerOf: (() => undefined) as never,
      send: async () => undefined,
      busy: () => busy,
      artifacts: { save: () => undefined } as never,
    });

  it("is 2 a session, and 1 while the machine is busy", () => {
    expect(service(false).limit("s1")).toBe(2);
    expect(service(true).limit("s1")).toBe(1);
  });
});
