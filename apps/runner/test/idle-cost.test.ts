import { statSync } from "node:fs";
import { join } from "node:path";
import type { RunnerCommandOf } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type RunningRunner, startRunner } from "../src";
import { removeDir, TestServer, tempDir } from "./helpers";

/**
 * What an idle runner costs (#599): with a server attached and sessions hosted but nothing
 * happening, it must do no work at all. Journal appends and WebSocket deliveries are counted
 * (deterministic), and CPU time is bounded far below the one core a spin would burn.
 */
let home: string;
let runner: RunningRunner | undefined;
let server: TestServer | undefined;

beforeEach(() => {
  home = tempDir("codeden-idle-");
});
afterEach(async () => {
  await server?.close();
  await runner?.close();
  removeDir(home);
});

const start = (sessionId: string): RunnerCommandOf<"session.start"> => ({
  name: "session.start",
  sessionId,
  providerId: "fake",
  checkpoints: false,
  options: {
    sessionId,
    role: "agent",
    cwd: home,
    autonomy: "auto",
    mcpServers: [],
    additionalDirectories: [],
    planMode: false,
  },
});

function journalSize(): number {
  try {
    return statSync(join(home, "runner", "journal.jsonl")).size;
  } catch {
    return 0;
  }
}

it("sits idle without appending, delivering or burning CPU", async () => {
  runner = await startRunner({ home, enableFakeProvider: true });
  server = await TestServer.attach(runner);
  for (const id of ["idle-1", "idle-2"]) await server.request(start(id));
  // Let the handshake's provider refresh and the sessions' ready events settle.
  await new Promise((r) => setTimeout(r, 250));

  const delivered = server.messages.length;
  const journaled = journalSize();
  const cpuBefore = process.cpuUsage();
  await new Promise((r) => setTimeout(r, 250));
  const cpuAfter = process.cpuUsage(cpuBefore);
  const cpuMs = (cpuAfter.user + cpuAfter.system) / 1000;

  expect(server.messages.length).toBe(delivered);
  expect(journalSize()).toBe(journaled);
  // A spin would take ~100% of a core (250 ms here); ordinary timer/GC noise is a few ms.
  expect(cpuMs).toBeLessThan(100);
});
