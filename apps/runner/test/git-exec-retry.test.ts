import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git } from "../src/git/exec";

/**
 * A stubbed git (#175): each spawned process follows the next scripted step, so a test can
 * make the first `rev-parse` outlast its budget and the retry answer in time, without a real
 * slow git. A `hang` process closes only when the timeout kills it (the kill is stubbed), so
 * the timeout path is deterministic; a `slow` one closes after its delay.
 */
type Step = { kind: "hang" } | { kind: "slow"; afterMs: number; stdout?: string; code?: number };

const fake = vi.hoisted(() => ({
  steps: [] as Step[],
  spawns: [] as string[][],
  /** pid -> close, for the hanging processes the timeout kills. */
  hanging: new Map<number, () => void>(),
  nextPid: 1_000,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const spawn = (_file: string, argv: string[]) => {
    fake.spawns.push(argv);
    const step: Step = fake.steps.shift() ?? { kind: "hang" };
    const pid = fake.nextPid++;
    const child = Object.assign(new EventEmitter(), {
      pid,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: { on: () => undefined, end: () => undefined },
    });
    const close = () => {
      if (step.kind === "slow" && step.stdout) child.stdout.emit("data", Buffer.from(step.stdout));
      child.emit("close", step.kind === "slow" ? (step.code ?? 0) : 0);
    };
    if (step.kind === "hang") fake.hanging.set(pid, close);
    else setTimeout(close, step.afterMs);
    return child;
  };
  return { ...real, spawn: spawn as unknown as typeof real.spawn };
});

// The timeout kills the process: close it instead of touching a real one.
vi.mock("../src/process/tree", () => ({
  killTree: async (pid: number) => {
    fake.hanging.get(pid)?.();
    fake.hanging.delete(pid);
  },
}));

let dir: string;
beforeEach(() => {
  fake.steps.length = 0;
  fake.spawns.length = 0;
  fake.hanging.clear();
  dir = mkdtempSync(join(tmpdir(), "codeden-git-retry-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The error a call rejects with (fails the test when it resolves instead). */
async function failure(run: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await run;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("Expected the git call to fail");
}

describe("read-only git timeouts (#175)", () => {
  it("retries a timed-out rev-parse once with a longer budget", async () => {
    fake.steps.push(
      // Outlasts the 100 ms first budget...
      { kind: "hang" },
      // ...but answers within the 300 ms retry (3x), which the first budget would have cut.
      { kind: "slow", afterMs: 150, stdout: "abc123\n" },
    );
    const result = await git(dir, ["rev-parse", "HEAD"], { timeoutMs: 100 });
    expect(result.stdout.toString()).toBe("abc123\n");
    expect(fake.spawns).toHaveLength(2);
  });

  it("surfaces git_timeout with the subcommand and the retry budget once exhausted", async () => {
    fake.steps.push({ kind: "hang" }, { kind: "hang" });
    const error = await failure(git(dir, ["rev-parse", "--verify", "HEAD"], { timeoutMs: 100 }));
    expect(error.code).toBe("git_timeout");
    expect(error.message).toContain("git rev-parse");
    expect(error.message).toContain("300 ms");
    expect(error.message).toContain("retry");
    expect(fake.spawns).toHaveLength(2);
  });

  it("never retries a writing call", async () => {
    fake.steps.push({ kind: "hang" });
    const error = await failure(git(dir, ["worktree", "remove", "--", dir], { timeoutMs: 100 }));
    expect(error.code).toBe("git_timeout");
    expect(error.message).toContain("git worktree remove");
    expect(fake.spawns).toHaveLength(1);
  });

  it("tells worktree list (read) from worktree prune (write)", async () => {
    fake.steps.push({ kind: "hang" }, { kind: "slow", afterMs: 50, stdout: "worktree x\n" });
    const listed = await git(dir, ["worktree", "list", "--porcelain"], { timeoutMs: 100 });
    expect(listed.stdout.toString()).toContain("worktree x");
    expect(fake.spawns).toHaveLength(2);

    fake.steps.push({ kind: "hang" });
    await expect(git(dir, ["worktree", "prune"], { timeoutMs: 100 })).rejects.toMatchObject({
      code: "git_timeout",
    });
    expect(fake.spawns).toHaveLength(3);
  });
});
