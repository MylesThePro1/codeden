import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BACKGROUND_RUN_NOTICE,
  type BackgroundCommand,
  BackgroundRunData,
  type RawEventEnvelope,
  type RunnerCommandOf,
  StartSessionResponse,
  type UserInput,
} from "@codeden/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BackgroundCommands,
  defaultBackgroundGlobalLimit,
} from "../src/services/sessions/background-commands";
import { type Harness, startHarness, waitUntil } from "./support/harness";

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h?.close();
});

/** An MCP client for a session, talking to the runner's local proxy as agents do (§4.4). */
async function connect(sessionId: string, hh: Harness = h): Promise<Client> {
  const url = hh.server.runner?.mcpProxyUrl;
  if (!url) throw new Error("no proxy url");
  const token = hh.server.services.mcpTokens.mint({
    role: "agent",
    sessionId,
    projectId: hh.projectId,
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
async function snapshotItems(sessionId: string, hh: Harness = h) {
  const snap = (await hh.api("GET", `/sessions/${sessionId}/snapshot`)).body as {
    items: Array<{ item: Record<string, unknown> }>;
  };
  return snap.items.map((i) => i.item);
}

/** The background completion card of a command in the session's transcript. */
async function bgCard(sessionId: string, commandId: string) {
  const items = await snapshotItems(sessionId);
  const item = items.find(
    (i) => i.code === BACKGROUND_RUN_NOTICE && i.id === `background-${commandId}`,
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
function scriptIn(sessionId: string, name: string, body: string, hh: Harness = h): string {
  const cwd = hh.server.services.sessionRepo.get(sessionId).cwd;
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

  it("Stop (interrupt) between turns kills the session's background trees", async () => {
    const sessionId = await h.startFakeSession("stop means stop");
    const client = await connect(sessionId);
    const sleeper = scriptIn(sessionId, "interrupt.mjs", `setTimeout(() => {}, 60000);`);
    const started = await client.callTool({
      name: "run_background",
      arguments: { command: sleeper, label: "interrupt-me" },
    });
    const commandId = /bg-[0-9a-f-]{36}/.exec(text(started))?.[0] as string;
    await client.close();
    const polled = await h.server.services.backgrounds.poll(sessionId, commandId);
    expect(alive(polled.pid)).toBe(true);

    const res = await h.api("POST", `/sessions/${sessionId}/interrupt`, {});
    expect(res.status).toBe(200);
    await waitUntil(() => (!alive(polled.pid) ? true : undefined));
    await waitUntil(async () => ((await bgCard(sessionId, commandId)) ? true : undefined));
    expect((await bgCard(sessionId, commandId))?.data.command.state).toBe("stopped");
  });

  it("archiving a failed session still kills its background trees", async () => {
    // A session whose last turn failed is neither idle nor active: archiving it used to
    // skip the stop entirely, leaving its background trees running (#86 review).
    const res = await h.api("POST", "/sessions", {
      projectId: h.projectId,
      provider: "fake",
      purpose: "fail then archive",
      input: { text: "[fail] boom" },
    });
    const started = StartSessionResponse.parse(res.body);
    if (started.status !== "started") throw new Error(`not started: ${started.status}`);
    const sessionId = started.sessionId;
    await waitUntil(async () =>
      (await h.detail(sessionId)).session.status === "failed" ? true : undefined,
    );

    const client = await connect(sessionId);
    const sleeper = scriptIn(sessionId, "archive.mjs", `setTimeout(() => {}, 60000);`);
    const bg = await client.callTool({
      name: "run_background",
      arguments: { command: sleeper, label: "archive-me" },
    });
    expect(bg.isError).toBeFalsy();
    const commandId = /bg-[0-9a-f-]{36}/.exec(text(bg))?.[0] as string;
    await client.close();
    const polled = await h.server.services.backgrounds.poll(sessionId, commandId);
    expect(polled.state).toBe("running");
    expect(alive(polled.pid)).toBe(true);

    const archived = await h.api("POST", `/sessions/${sessionId}/archive`, { force: true });
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    await waitUntil(() => (!alive(polled.pid) ? true : undefined));
  });

  it("Stop ends both a running check and background trees, not just one", async () => {
    // A second harness whose project hangs its only check after the turn.
    const h2 = await startHarness(
      {},
      {
        "hang.js": "setTimeout(() => {}, 60000);",
        ".codeden/project.json": JSON.stringify({ checks: ["node hang.js"] }),
      },
    );
    try {
      const startRes = await h2.api("POST", "/sessions", {
        projectId: h2.projectId,
        provider: "fake",
        purpose: "work with a hanging check",
        input: { text: "work with a hanging check" },
        untilChecksPass: true,
      });
      const startedSession = StartSessionResponse.parse(startRes.body);
      if (startedSession.status !== "started")
        throw new Error(`not started: ${startedSession.status}`);
      const sessionId = startedSession.sessionId;
      await waitUntil(async () =>
        (await h2.detail(sessionId)).session.status === "idle" ? true : undefined,
      );
      // The check run is in progress on its card…
      await waitUntil(async () => {
        const items = await snapshotItems(sessionId, h2);
        return items.some((i) => i["code"] === "check_run" && i["status"] === "in_progress")
          ? true
          : undefined;
      });
      // …and a background sleeper runs beside it.
      const client = await connect(sessionId, h2);
      const sleeper = scriptIn(sessionId, "both.mjs", `setTimeout(() => {}, 60000);`, h2);
      const started = await client.callTool({
        name: "run_background",
        arguments: { command: sleeper, label: "both" },
      });
      expect(started.isError).toBeFalsy();
      const commandId = /bg-[0-9a-f-]{36}/.exec(text(started))?.[0] as string;
      await client.close();
      const polled = await h2.server.services.backgrounds.poll(sessionId, commandId);
      expect(alive(polled.pid)).toBe(true);

      const res = await h2.api("POST", `/sessions/${sessionId}/interrupt`, {});
      expect(res.status).toBe(200);
      // Both dead: the background pid is gone…
      await waitUntil(() => (!alive(polled.pid) ? true : undefined));
      // …and the check card ended as stopped, not still running.
      await waitUntil(async () => {
        const items = await snapshotItems(sessionId, h2);
        const card = items.find((i) => i["code"] === "check_run");
        return card?.["status"] === "completed" &&
          (card["data"] as { outcome?: string })?.outcome === "stopped"
          ? true
          : undefined;
      });
      const bgCardItem = (await snapshotItems(sessionId, h2)).find(
        (i) => i["id"] === `background-${commandId}`,
      );
      expect(bgCardItem).toBeTruthy();
    } finally {
      await h2.close();
    }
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
      globalLimit: () => 99,
      artifacts: { save: () => undefined } as never,
      codedenHome: "/home/.codeden",
    });

  it("is 2 a session, and 1 while the machine is busy", () => {
    expect(service(false).limit("s1")).toBe(2);
    expect(service(true).limit("s1")).toBe(1);
  });

  it("bounds the box-wide lane at cores−1 unless the env sizes it", () => {
    expect(defaultBackgroundGlobalLimit(6, {})).toBe(5);
    expect(defaultBackgroundGlobalLimit(2, {})).toBe(1);
    expect(defaultBackgroundGlobalLimit(6, { CODEDEN_BACKGROUND_GLOBAL: "3" })).toBe(3);
    expect(defaultBackgroundGlobalLimit(6, { CODEDEN_BACKGROUND_GLOBAL: "0" })).toBe(5);
    expect(defaultBackgroundGlobalLimit(6, { CODEDEN_BACKGROUND_GLOBAL: "nope" })).toBe(5);
  });
});

describe("restart reconcile: kill-or-adopt (#86 review)", () => {
  const session = {
    id: "s1",
    rootThreadId: "root",
    projectId: null,
    archivedAt: null,
    status: "idle",
    cwd: "/wt/s1",
    provider: "fake",
    role: "agent" as const,
    autonomy: "auto" as const,
    planMode: false,
  };
  const runningCommand: BackgroundCommand = {
    id: "bg-1",
    sessionId: "s1",
    label: "build",
    command: "pnpm build",
    state: "running",
    startedAt: "2026-12-15T10:00:00.000Z",
    exitCode: null,
    outputTail: "",
    outputChars: 0,
  };

  /** A service over scripted runner/store/repo seams, capturing cards and wakes. */
  function makeUnit(
    runnerRequest: (
      cmd: RunnerCommandOf<"background.start"> | { name: string },
    ) => Promise<unknown>,
  ) {
    const sent: UserInput[] = [];
    const appended: unknown[] = [];
    let listener: ((events: RawEventEnvelope[]) => void) | undefined;
    const service = new BackgroundCommands({
      store: {
        subscribe: (fn: (events: RawEventEnvelope[]) => void) => {
          listener = fn;
          return () => undefined;
        },
        append: (events: unknown[]) => appended.push(...events),
      } as never,
      repo: {
        get: () => session,
        find: () => ({ session }),
        rootTurnIds: () => ["t1"],
        list: () => [session],
      } as never,
      project: () => undefined,
      runnerOf: (() => ({
        request: async (cmd: { name: string }) => runnerRequest(cmd),
      })) as never,
      send: async (_id: string, input: UserInput) => {
        sent.push(input);
      },
      busy: () => false,
      globalLimit: () => 99,
      artifacts: { save: () => ({ id: "art-1" }) } as never,
      codedenHome: "/home/.codeden",
    });
    service.start();
    return { service, sent, appended, emit: (events: RawEventEnvelope[]) => listener?.(events) };
  }

  const gone = () =>
    Object.assign(new Error("No background command bg-1 for this session"), {
      code: "unknown_background_command",
    });
  const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };

  it("closes out a tracked command the runner lost, instead of leaving a phantom", async () => {
    const { service, sent } = makeUnit(async (cmd) => {
      if (cmd.name === "background.start") return runningCommand;
      throw gone();
    });
    await service.startCommand("s1", { command: "pnpm build", label: "build" });
    expect(service.running("s1")).toBe(1);

    const polled = await service.poll("s1", "bg-1");
    expect(polled).toMatchObject({ state: "failed", exitCode: null });
    await flush();
    expect(service.running("s1")).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain("did not finish (the runner restarted)");
  });

  it("adopts commands the runner still runs, and cards their completion", async () => {
    const { service, sent, appended, emit } = makeUnit(async (cmd) => {
      if (cmd.name === "background.list") return { commands: [runningCommand] };
      throw new Error(`unexpected ${cmd.name}`);
    });
    await service.onRunnerReady();
    expect(service.running("s1")).toBe(1);

    emit([
      {
        seq: 1,
        ts: "2026-12-15T10:01:00.000Z",
        sessionId: "s1",
        type: "background.completed",
        payload: {
          command: { ...runningCommand, state: "completed", exitCode: 0 },
          output: "built",
        },
      },
    ]);
    await flush();
    expect(service.running("s1")).toBe(0);
    expect(appended).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain("completed (exit 0)");
  });
});
