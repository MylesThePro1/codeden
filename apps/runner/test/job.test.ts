import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJob, usageOf } from "../src/process/job";
import { isRunaway } from "../src/process/runaways";
import { isAlive } from "../src/process/tree";
import { SessionAgent } from "../src/session-agent";

const MINUTE = 60_000;
const own = new Set(["agent"]);

describe("isRunaway", () => {
  const at = (name: string, minutes: number, cpuMinutes: number) =>
    isRunaway({ name, startedAt: 0, cpuMs: cpuMinutes * MINUTE }, own, minutes * MINUTE);

  it("is a search after ten minutes, whether it works or waits", () => {
    expect(at("find", 9, 9)).toBe(false);
    expect(at("find", 11, 0)).toBe(true);
  });

  it("is anything else only when it was busy for an hour", () => {
    expect(at("python", 59, 59)).toBe(false);
    expect(at("python", 61, 5)).toBe(false);
    expect(at("python", 61, 50)).toBe(true);
  });

  it("is never the agent itself or a build daemon", () => {
    expect(at("agent", 600, 600)).toBe(false);
    expect(at("java", 600, 600)).toBe(false);
  });
});

// A program whose parent ends at once, as Git Bash leaves them: its pid is all that is printed.
const ORPHAN = `const {spawn}=require("node:child_process");
const inner="const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)'],{detached:true,stdio:'ignore',windowsHide:true});console.log(c.pid);c.unref()";
setTimeout(()=>spawn(process.execPath,["-e",inner],{stdio:["ignore","inherit","inherit"],windowsHide:true}),500);
setInterval(()=>{},1e3);`;

const firstPid = (child: ReturnType<typeof spawn>) =>
  new Promise<number>((resolve) => {
    child.stdout?.once("data", (data: Buffer) => resolve(Number(String(data).trim())));
  });

describe.runIf(process.platform === "win32")("a job", () => {
  const ends: (() => void)[] = [];
  afterEach(() => {
    for (const end of ends.splice(0)) end();
  });

  it("knows a program whose parent has ended", async () => {
    const job = createJob();
    const agent = spawn(process.execPath, ["-e", ORPHAN], { windowsHide: true });
    ends.push(() => agent.kill());
    job?.add(agent.pid as number);
    const orphan = await firstPid(agent);
    ends.push(() => isAlive(orphan) && process.kill(orphan));
    agent.kill();
    await vi.waitFor(() => expect(isAlive(agent.pid as number)).toBe(false));
    expect(job?.pids()).toContain(orphan);
    expect(usageOf(orphan)).toMatchObject({ name: "node" });
    expect(Math.abs((usageOf(orphan)?.startedAt ?? 0) - Date.now())).toBeLessThan(30_000);
  }, 60_000);

  it("ends everything in it when the runner dies", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codeden-job-"));
    ends.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "runner.mts");
    writeFileSync(
      file,
      `import { spawn } from "node:child_process";
import { createJob } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "../src/process/job.ts")).href)};
const agent = spawn(process.execPath, ["-e", ${JSON.stringify(ORPHAN)}], { stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
createJob()!.add(agent.pid!);
setInterval(() => {}, 1000);`,
    );
    const runner = spawn(process.execPath, [file], { windowsHide: true });
    ends.push(() => runner.kill());
    const orphan = await firstPid(runner);
    expect(isAlive(orphan)).toBe(true);
    runner.kill("SIGKILL");
    await vi.waitFor(() => expect(isAlive(orphan)).toBe(false), { timeout: 10_000 });
  }, 60_000);

  const bash = join(process.env.ProgramFiles ?? "", "Git", "bin", "bash.exe");
  it.runIf(existsSync(bash))(
    "ends a Git Bash command with its agent's session",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "codeden-job-"));
      ends.push(() => rmSync(dir, { recursive: true, force: true }));
      const session = new SessionAgent("s1", dir, {
        scope: () => "worktree",
        isInWorktree: true,
        servers: [],
        changed: () => {},
        spared: () => [],
      });
      session.opened();
      // The agent's tool gave up on the command, so only the search behind it is left.
      const agent = spawn(
        process.execPath,
        [
          "-e",
          `setTimeout(()=>{const c=require("node:child_process").spawn(${JSON.stringify(bash)},["-c","tail -f /dev/null | cat & echo $(cat /proc/$!/winpid); wait"],{stdio:["ignore","inherit","inherit"],windowsHide:true});},500);setInterval(()=>{},1e3)`,
        ],
        { windowsHide: true },
      );
      ends.push(() => agent.kill());
      session.processes.watch(agent);
      const left = await firstPid(agent);
      expect(isAlive(left)).toBe(true);
      const remains = await session.stop({ force: true });
      expect(remains.programs).toEqual([]);
      expect(isAlive(left)).toBe(false);
    },
    60_000,
  );
});
