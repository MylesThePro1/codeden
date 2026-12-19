import {
  type BuildCacheEnv,
  checkTimeoutMs,
  isActiveSession,
  isGameCheck,
  isMinecraftCheck,
  type ProjectCheck,
  type RunnerCommandResult,
  type Session,
} from "@codeden/contracts";
import type { SandboxService } from "../../execution/sandboxes";
import type { RunnerPort, RunnerRouter } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";

export type RunnerAudit = (
  builder: Session,
  command: string,
  head: string,
) => Promise<{ ok: boolean; detail: string } | null>;

/** Runs one of an item's frozen project checks on its builder's runner; null when it couldn't. */
export type RunnerCheck = (
  builder: Session,
  check: ProjectCheck,
) => Promise<RunnerCommandResult<"check.run"> | null>;

/** Added to a check's own timeout before CodeDen stops waiting for the runner's answer. */
const CHECK_RUN_MARGIN_MS = 60_000;
/** The audit command has no timeout of its own: five minutes, like the local audit. */
const AUDIT_TIMEOUT_MS = 300_000;

/** Remote checks run under the session's normal process supervisor. Quote each argument
 * like the local exec path, and refuse stale results even if HEAD moved during the scan. */
export function auditCommand(command: string, head: string): string {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) || !command.trim())
    throw new Error("A specific revision and audit command are required");
  const argv = command
    .trim()
    .split(/\s+/)
    .map((arg) => `'${arg.replaceAll("'", "'\\''")}'`)
    .join(" ");
  const check = `actual=$(git rev-parse --verify HEAD) && [ "$actual" = "${head}" ] && changes=$(git status --porcelain --untracked-files=normal) && [ -z "$changes" ] || exit 86`;
  return [check, `${argv} || exit 1`, check].join("\n");
}

/**
 * The session's runner, once the session is settled for work outside a turn (not busy, its
 * worktree there) and, for a remote workspace, its sandbox is placed and awake. Null when it
 * isn't: the caller waits and asks again later.
 */
async function settledRunner(
  repo: SessionRepo,
  runners: RunnerRouter,
  sandboxes: Pick<SandboxService, "power" | "assertPlacement" | "recordFor">,
  builder: Session,
): Promise<{ session: Session; runner: RunnerPort } | null> {
  const id = builder.id;
  const session = repo.get(id);
  if (isActiveSession(session) || session.worktreeRemovedAt || session.workspace?.releasing)
    return null;
  const runner = runners.forSession(id);
  const backend = session.workspace?.backend;
  if (backend && backend !== "local") {
    const record = sandboxes.recordFor(session);
    if (!record || record.sessionId !== id || record.backend !== backend) return null;
    sandboxes.assertPlacement(session);
    if (session.workspace?.paused || !runner.isConnected()) {
      await sandboxes.power(session, true);
      repo.workspaceUpdate([id], (s) => ({
        ...s,
        workspace: { ...s.workspace, paused: false },
      }));
    }
    if (!runner.isConnected() || runner.remote?.().backend !== record.backend) return null;
  }
  return { session, runner };
}

export function runnerAudit(
  repo: SessionRepo,
  runners: RunnerRouter,
  sandboxes: Pick<SandboxService, "power" | "assertPlacement" | "recordFor">,
): RunnerAudit {
  return async (builder, command, head) => {
    const id = builder.id;
    if (!head || repo.moving(id)) return null;
    return repo.exclusive([id], async () => {
      const settled = await settledRunner(repo, runners, sandboxes, builder);
      if (!settled) return null;
      const result = await settled.runner.request(
        {
          name: "check.run",
          sessionId: id,
          cwd: settled.session.cwd,
          command: auditCommand(command, head),
          timeoutMs: AUDIT_TIMEOUT_MS,
        },
        AUDIT_TIMEOUT_MS + 15_000,
      );
      if (result.cancelled || repo.get(id).runnerId !== settled.session.runnerId) return null;
      if (result.exitCode === 86)
        return {
          ok: false,
          detail: "The remote checkout must be clean at the PR head before and after the audit.",
        };
      return result.exitCode === 0 && !result.timedOut
        ? { ok: true, detail: "Remote audit passed" }
        : {
            ok: false,
            detail: result.timedOut
              ? "Remote audit timed out"
              : "Remote audit failed. Check the builder environment.",
          };
    });
  };
}

/**
 * Run a project's frozen check on the builder's runner, in its worktree at the PR head: the
 * same `check.run` rail session checks use (its own timeout, Minecraft smoke checks included),
 * so the factory's gate and the sessions share one execution path.
 */
export function runnerCheck(
  repo: SessionRepo,
  runners: RunnerRouter,
  sandboxes: Pick<SandboxService, "power" | "assertPlacement" | "recordFor">,
  /** The shared build caches of a project's checks, if it opted into any (#100). */
  buildCacheOf: (projectId: string) => BuildCacheEnv | undefined = () => undefined,
): RunnerCheck {
  return async (builder, check) => {
    const id = builder.id;
    if (repo.moving(id)) return null;
    return repo.exclusive([id], async () => {
      const settled = await settledRunner(repo, runners, sandboxes, builder);
      if (!settled) return null;
      const timeoutMs = checkTimeoutMs(check);
      const buildCache = builder.projectId ? buildCacheOf(builder.projectId) : undefined;
      const result = await settled.runner.request(
        {
          name: "check.run",
          sessionId: id,
          cwd: settled.session.cwd,
          ...(isMinecraftCheck(check)
            ? { minecraft: check.minecraft }
            : isGameCheck(check)
              ? { game: check.game }
              : { command: check.command }),
          timeoutMs,
          ...(buildCache ? { buildCache } : {}),
        },
        timeoutMs + CHECK_RUN_MARGIN_MS,
      );
      if (result.cancelled || repo.get(id).runnerId !== settled.session.runnerId) return null;
      return result;
    });
  };
}
