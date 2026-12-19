import { existsSync } from "node:fs";
import {
  CHECK_OUTPUT_LIMIT,
  type RunnerCommandOf,
  type RunnerCommandResult,
} from "@codeden/contracts";
import { CommandError } from "../errors";
import { runGameCheck } from "../game/check";
import { cwdMissing } from "../git/exec";
import type { ProcessSupervisor } from "../process/supervisor";
import { buildCacheProcessEnv } from "./build-cache";
import { planGradleCheck, probeJavaMajor } from "./gradle";
import { runMinecraftSmoke } from "./minecraft-smoke";

/**
 * A session's project checks (§9 Project checks), run one at a time per session at the
 * server's request: `check.run` runs a command in the session's folder and answers with how it
 * ended and the end of its output; `check.cancel` (and `session.stop`) kills it. A check ends
 * when its own process exits, taking what it left running in the background with it
 * (`RunShellOptions.endTree`, which its result doesn't wait for); its timeout and `check.cancel`
 * always end it and free the session's slot. A Minecraft smoke check (#104) instead boots its
 * server argv without a shell, waits for the ready text and stops it on stdin, its whole tree
 * killed on any path (`minecraft-smoke.ts`); a game check resolves a Godot/Unity/Unreal/Blender
 * action to an argv and refuses it when the tool is absent (`game/check.ts`,
 * `docs/game-toolchain.md`). The server decides what runs, from the checks it froze on the
 * session; nothing here reads `.codeden/project.json`.
 */
export class CheckRunner {
  private readonly running = new Map<string, AbortController>();

  constructor(
    private readonly supervisor: ProcessSupervisor,
    private readonly env: NodeJS.ProcessEnv = process.env,
    /** The java major for the Gradle JDK gate; injectable for tests. */
    private readonly javaMajor: () => number | null | Promise<number | null> = probeJavaMajor,
    /** This runner's home: shared build caches live under it (#100). */
    private readonly home: string = "",
  ) {}

  async run(cmd: RunnerCommandOf<"check.run">): Promise<RunnerCommandResult<"check.run">> {
    if (!existsSync(cmd.cwd)) throw cwdMissing(cmd.cwd);
    if (this.running.has(cmd.sessionId)) {
      throw new CommandError("check_running", "A check is already running for this session");
    }
    const shapes = [cmd.command, cmd.minecraft, cmd.game].filter((s) => s !== undefined).length;
    if (shapes > 1) {
      throw new CommandError(
        "check_invalid",
        "A check is one of a shell command, a Minecraft smoke check or a game check",
      );
    }
    if (shapes === 0) {
      throw new CommandError(
        "check_invalid",
        "A check needs a command, a Minecraft smoke check or a game check",
      );
    }
    const abort = new AbortController();
    this.running.set(cmd.sessionId, abort);
    const started = Date.now();
    let output = "";
    let total = 0;
    // Shared build caches (#100), then the CI marker agent shells get (§4.2), when asked.
    const env = {
      ...buildCacheProcessEnv(cmd.buildCache, this.home, this.env),
      ...(cmd.ciEnv === false ? {} : { CI: this.env.CI || "true" }),
    };
    try {
      if (cmd.minecraft) {
        return await runMinecraftSmoke({
          supervisor: this.supervisor,
          cwd: cmd.cwd,
          config: cmd.minecraft,
          timeoutMs: cmd.timeoutMs,
          signal: abort.signal,
          env,
        });
      }
      if (cmd.game) {
        return await runGameCheck({
          supervisor: this.supervisor,
          cwd: cmd.cwd,
          config: cmd.game,
          timeoutMs: cmd.timeoutMs,
          signal: abort.signal,
          env,
        });
      }
      // A Gradle wrapper check is resolved first: the platform wrapper, and a JDK gate when
      // the build declares a Java major newer than the java on PATH. Its timeout is the
      // check's own, untouched.
      const plan = await planGradleCheck(cmd.command as string, {
        cwd: cmd.cwd,
        javaMajor: this.javaMajor,
      });
      if (plan?.blocked) {
        return {
          exitCode: 1,
          timedOut: false,
          cancelled: false,
          durationMs: Date.now() - started,
          output: plan.blocked,
          truncated: false,
        };
      }
      const command = plan?.command ?? (cmd.command as string);
      const result = await this.supervisor.runShell(command, {
        cwd: cmd.cwd,
        timeoutMs: cmd.timeoutMs,
        // Like an agent's shell (§4.2): tools behave as in CI and never wait on a prompt.
        env,
        label: `check: ${command}`,
        signal: abort.signal,
        // A server or watcher a check leaves behind goes with it, and can't hold up its end.
        endTree: true,
        onOutput: (chunk) => {
          total += chunk.length;
          output = (output + chunk).slice(-CHECK_OUTPUT_LIMIT);
        },
      });
      const killed = result.timedOut || result.cancelled === true;
      return {
        exitCode: killed ? null : result.exitCode,
        timedOut: result.timedOut && result.cancelled !== true,
        cancelled: result.cancelled === true,
        durationMs: Date.now() - started,
        output,
        truncated: total > output.length,
      };
    } finally {
      if (this.running.get(cmd.sessionId) === abort) this.running.delete(cmd.sessionId);
    }
  }

  /** Whether a check runs for this session now (idle suspension must not cut under it, #99). */
  isBusy(sessionId: string): boolean {
    return this.running.has(sessionId);
  }

  /** Kill the session's running check; false when none runs. */
  cancel(sessionId: string): boolean {
    const abort = this.running.get(sessionId);
    if (!abort) return false;
    abort.abort();
    return true;
  }
}
