import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectHook } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  ProcessSupervisor,
  type RunShellOptions,
  type RunShellResult,
} from "../src/process/supervisor";
import { HookRunner } from "../src/workspace/hooks";

const cwd = mkdtempSync(join(tmpdir(), "codeden-pre-tool-"));
const hook = (patch: Partial<ProjectHook> = {}): ProjectHook => ({
  event: "pre_tool",
  command: "guard",
  ...patch,
});

function gateWith(hooks: ProjectHook[], result: Partial<RunShellResult> = {}, stderr = "") {
  const calls: RunShellOptions[] = [];
  const supervisor = {
    runShell: async (_command: string, opts: RunShellOptions) => {
      calls.push(opts);
      opts.onStderr?.(stderr);
      return { exitCode: 0, timedOut: false, ...result };
    },
  } as never;
  const gate = new HookRunner(supervisor, {}).preToolGate("s1", cwd, hooks, false, "/main");
  return { gate, calls };
}

const call = { toolName: "Bash", input: { command: "ls" } };

describe("pre_tool gate", () => {
  it("lets exit 0 through and sends the call as JSON on stdin", async () => {
    const { gate, calls } = gateWith([hook({ matcher: "bash" })]);
    expect(await gate?.(call)).toEqual({ warnings: [] });
    expect(JSON.parse(calls[0]?.input ?? "")).toEqual({
      event: "pre_tool",
      ...call,
      cwd,
      sessionId: "s1",
    });
    expect(calls[0]?.env).toEqual({ CODEDEN_PROJECT_DIR: "/main" });
  });

  it("blocks on exit 2 with a bounded stderr as the reason", async () => {
    const { gate } = gateWith([hook()], { exitCode: 2 }, `no rm ${"x".repeat(20_000)}`);
    const verdict = await gate?.(call);
    expect(verdict?.blocked).toContain("no rm");
    expect(verdict?.blocked?.length).toBeLessThan(4_200);
    expect(verdict?.warnings).toEqual(["pre_tool hook `guard` blocked Bash"]);
  });

  it.each([
    [{ exitCode: null, timedOut: true }, "timed out"],
    [{ exitCode: 1 }, "exit 1"],
    [{ exitCode: null }, "could not start"],
  ])("warns when a hook can't answer, and blocks if required (%o)", async (result, why) => {
    const optional = await gateWith([hook()], result).gate?.(call);
    expect(optional?.blocked).toBeUndefined();
    expect(optional?.warnings.join()).toContain(why);
    const required = await gateWith([hook({ required: true })], result).gate?.(call);
    expect(required?.blocked).toContain(why);
  });

  it("spawns nothing without a matching hook", async () => {
    const { gate, calls } = gateWith([hook({ matcher: "Edit" })]);
    expect(await gate?.(call)).toEqual({ warnings: [] });
    expect(calls).toEqual([]);
    expect(gateWith([hook({ event: "post_tool" })]).gate).toBeUndefined();
  });

  it("reads stdin and stderr through a real shell", async () => {
    const script =
      "process.stdin.on('data',d=>{process.stderr.write(JSON.parse(d).toolName);process.exit(2)})";
    const gate = new HookRunner(new ProcessSupervisor()).preToolGate("s1", cwd, [
      hook({ command: `node -e "${script}"` }),
    ]);
    expect((await gate?.(call))?.blocked).toMatch(/: Bash$/);
  });
});
