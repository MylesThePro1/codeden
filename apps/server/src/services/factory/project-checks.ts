import { join } from "node:path";
import {
  CHECK_DEFAULT_TIMEOUT_SEC,
  type ProjectCheck,
  checkTimeoutMs,
  checksOf,
} from "@codeden/contracts";
import { errorMessage } from "../errors";
import type { Exec } from "../exec";
import { inspectProjectConfig } from "../projects/project-config";

/** One run of the project's checks: whether they passed, and the words for the merge check. */
export interface ProjectChecksResult {
  ok: boolean;
  detail: string;
}

/** What the factory needs from `.codeden/project.json`: the checks, or why they can't run. */
export interface ProjectChecksGate {
  checks: ProjectCheck[];
  /**
   * Why the checks can't run: the file exists but won't parse, so no check in it applies.
   * Null when the file is missing or readable (a readable file may still declare no checks).
   */
  unreadable: string | null;
}

/**
 * The project's checks read from the project's own folder, never a builder's worktree (an agent
 * that rewrites `checks` there can't choose what the factory runs for it, §9). Read on every
 * verification pass, so fixing the file applies right away; unknown keys are still ignored, as
 * they are for sessions.
 */
export function projectChecksGate(projectPath: string): ProjectChecksGate {
  const { config, problems } = inspectProjectConfig(projectPath);
  if (!config)
    return { checks: [], unreadable: problems.length ? problems.join("; ") : null };
  return { checks: checksOf(config), unreadable: null };
}

/** The `test_results` detail when every check passed. */
export function checksPassedDetail(checks: readonly ProjectCheck[]): string {
  return `Project checks passed: ${checks.map((c) => `\`${c.command}\``).join(", ")}`;
}

/** The end of a command's output, one line, for a check's detail. */
export function outputTail(output: string): string {
  return output
    .trim()
    .split(/\r?\n/)
    .slice(-3)
    .join(" ")
    .slice(0, 300);
}

/** "600s", "10 min": a check's timeout limit, for a timed-out detail. */
function limitText(check: ProjectCheck): string {
  const sec = check.timeoutSec ?? CHECK_DEFAULT_TIMEOUT_SEC;
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60}s` : ""}`;
}

/** How one check ended, for the person (and the builder, in its revise round) reading the gate. */
export function checkFailureDetail(
  check: ProjectCheck,
  ending:
    | { kind: "exit"; code: number | null; output: string }
    | { kind: "timeout" }
    | { kind: "unrunnable"; reason: string },
): string {
  if (ending.kind === "timeout") return `\`${check.command}\` timed out (limit ${limitText(check)})`;
  if (ending.kind === "unrunnable") return `\`${check.command}\` couldn't run: ${ending.reason}`;
  const tail = outputTail(ending.output);
  return `\`${check.command}\` failed (exit ${ending.code ?? "?"}): ${tail || "no output"}`;
}

/**
 * The shell a check command runs under locally: the same shell semantics the runner gives a
 * session's checks (`check.run`), so a command means the same thing in both places.
 */
export function shellInvocation(command: string): { file: string; args: string[] } {
  if (process.platform === "win32") {
    const comspec =
      process.env.ComSpec ?? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
    return { file: comspec, args: ["/d", "/s", "/c", command] };
  }
  return { file: "sh", args: ["-c", command] };
}

/**
 * Run the project's checks in order in the builder's worktree (locally, on this machine), each
 * under its own timeout and with `CI=true` as sessions checks run. Stops at the first failure:
 * the revise round fixes it and every check runs again on the new head.
 */
export async function runProjectChecks(
  exec: Exec,
  checks: readonly ProjectCheck[],
  cwd: string,
): Promise<ProjectChecksResult> {
  for (const check of checks) {
    const { file, args } = shellInvocation(check.command);
    let res: Awaited<ReturnType<Exec>>;
    try {
      res = await exec(file, args, { cwd, timeoutMs: checkTimeoutMs(check), env: { CI: "true" } });
    } catch (error) {
      return { ok: false, detail: checkFailureDetail(check, { kind: "unrunnable", reason: errorMessage(error) }) };
    }
    if (res.notFound)
      return {
        ok: false,
        detail: checkFailureDetail(check, { kind: "unrunnable", reason: `${file} is not installed` }),
      };
    if (res.timedOut) return { ok: false, detail: checkFailureDetail(check, { kind: "timeout" }) };
    if (res.code !== 0)
      return {
        ok: false,
        detail: checkFailureDetail(check, {
          kind: "exit",
          code: res.code,
          output: `${res.stdout}\n${res.stderr}`,
        }),
      };
  }
  return { ok: true, detail: checksPassedDetail(checks) };
}
