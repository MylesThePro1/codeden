import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_OUTPUT_LIMIT } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { RunShellOptions, RunShellResult } from "../src/process/supervisor";
import { HookRunner } from "../src/workspace/hooks";

function fakeSupervisor(answer: (opts: RunShellOptions) => Promise<RunShellResult>) {
  const calls: Array<{ command: string; opts: RunShellOptions }> = [];
  return {
    calls,
    supervisor: {
      runShell: async (command: string, opts: RunShellOptions) => {
        calls.push({ command, opts });
        return answer(opts);
      },
    } as never,
  };
}

const cwd = mkdtempSync(join(tmpdir(), "codeden-hooks-"));

describe("HookRunner", () => {
  it("runs the command with the project's timeout, its own slot and a bounded output", async () => {
    const { calls, supervisor } = fakeSupervisor(async (opts) => {
      opts.onOutput?.("a".repeat(HOOK_OUTPUT_LIMIT));
      opts.onOutput?.("tail");
      return { exitCode: 0, timedOut: false };
    });
    const hooks = new HookRunner(supervisor, { CI: "1" } as NodeJS.ProcessEnv);
    const result = await hooks.run({
      name: "hook.run",
      sessionId: "s1",
      cwd,
      command: "pnpm lint",
      timeoutMs: 5_000,
    });
    expect(result).toMatchObject({
      exitCode: 0,
      timedOut: false,
      cancelled: false,
      truncated: true,
    });
    expect(result.output.endsWith("tail")).toBe(true);
    expect(result.output).toHaveLength(HOOK_OUTPUT_LIMIT);
    expect(calls[0]?.opts).toMatchObject({
      cwd,
      timeoutMs: 5_000,
      endTree: true,
      env: { CI: "1" },
    });
  });

  it("reports a timeout as a failure, never a retry", async () => {
    const { calls, supervisor } = fakeSupervisor(async () => ({
      exitCode: null,
      timedOut: true,
    }));
    const hooks = new HookRunner(supervisor);
    const result = await hooks.run({
      name: "hook.run",
      sessionId: "s1",
      cwd,
      command: "sleep 99",
      timeoutMs: 100,
    });
    expect(result).toMatchObject({ exitCode: null, timedOut: true, cancelled: false });
    expect(calls).toHaveLength(1);
    expect(hooks.isBusy("s1")).toBe(false);
  });

  it("cancels the running hook and refuses a second one for the same session", async () => {
    let seen: AbortSignal | undefined;
    const { supervisor } = fakeSupervisor(
      (opts) =>
        new Promise((resolve) => {
          seen = opts.signal;
          opts.signal?.addEventListener("abort", () =>
            resolve({ exitCode: null, timedOut: false, cancelled: true }),
          );
        }),
    );
    const hooks = new HookRunner(supervisor);
    const running = hooks.run({
      name: "hook.run",
      sessionId: "s1",
      cwd,
      command: "sleep 99",
      timeoutMs: 5_000,
    });
    await expect(
      hooks.run({
        name: "hook.run",
        sessionId: "s1",
        cwd,
        command: "again",
        timeoutMs: 5_000,
      }),
    ).rejects.toMatchObject({ code: "hook_running" });
    expect(hooks.isBusy("s1")).toBe(true);
    expect(hooks.cancel("s1")).toBe(true);
    expect(seen?.aborted).toBe(true);
    await expect(running).resolves.toMatchObject({ cancelled: true });
    expect(hooks.isBusy("s1")).toBe(false);
    expect(hooks.cancel("s1")).toBe(false);
  });

  it("refuses a folder that no longer exists", async () => {
    const hooks = new HookRunner(
      fakeSupervisor(async () => ({ exitCode: 0, timedOut: false })).supervisor,
    );
    await expect(
      hooks.run({
        name: "hook.run",
        sessionId: "s1",
        cwd: join(cwd, "gone"),
        command: "x",
        timeoutMs: 1_000,
      }),
    ).rejects.toMatchObject({ code: "cwd_missing" });
  });
});
