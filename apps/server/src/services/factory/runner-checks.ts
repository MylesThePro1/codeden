import { isActiveSession, type Session } from "@codeden/contracts";
import type { SandboxService } from "../../execution/sandboxes";
import type { RunnerRouter } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import { checkFailureDetail, type ProjectChecksResult } from "./project-checks";

/**
 * Run one of the project's checks in a remote builder's checkout (on its runner, under the
 * session's normal process supervisor). Null when the run couldn't be made or trusted (the
 * caller leaves the gate pending, never passes it).
 */
export type RunnerChecks = (
  builder: Session,
  command: string,
  head: string,
  timeoutMs: number,
) => Promise<ProjectChecksResult | null>;

/** Remote checks run under the session's normal process supervisor. Refuse stale results even
 * if HEAD moved during the run. */
export function checksCommand(command: string, head: string): string {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) || !command.trim())
    throw new Error("A specific revision and check command are required");
  const check = `actual=$(git rev-parse --verify HEAD) && [ "$actual" = "${head}" ] && changes=$(git status --porcelain --untracked-files=normal) && [ -z "$changes" ] || exit 86`;
  return [check, `( ${command} ) || exit 1`, check].join("\n");
}

export function runnerChecks(
  repo: SessionRepo,
  runners: RunnerRouter,
  sandboxes: Pick<SandboxService, "power" | "assertPlacement" | "recordFor">,
): RunnerChecks {
  return async (builder, command, head, timeoutMs) => {
    const id = builder.id;
    if (!head || repo.moving(id)) return null;
    return repo.exclusive([id], async () => {
      const session = repo.get(id);
      if (
        isActiveSession(session) ||
        session.worktreeRemovedAt ||
        session.workspace?.releasing ||
        !session.runnerId ||
        session.runnerId !== builder.runnerId
      )
        return null;
      const record = sandboxes.recordFor(session);
      if (!record || record.sessionId !== id || record.backend !== session.workspace?.backend)
        return null;
      sandboxes.assertPlacement(session);
      if (session.workspace.paused || !runners.forRunnerId(session.runnerId).isConnected()) {
        await sandboxes.power(session, true);
        repo.workspaceUpdate([id], (s) => ({ ...s, workspace: { ...s.workspace, paused: false } }));
      }
      const runner = runners.forRunnerId(session.runnerId);
      if (
        !runner.isConnected() ||
        runner.runnerId() !== session.runnerId ||
        runner.remote?.().backend !== record.backend
      )
        return null;
      const result = await runner.request(
        {
          name: "check.run",
          sessionId: id,
          cwd: session.cwd,
          command: checksCommand(command, head),
          timeoutMs,
        },
        timeoutMs + 15000,
      );
      if (result.cancelled || repo.get(id).runnerId !== session.runnerId) return null;
      const check = { command, timeoutSec: timeoutMs / 1000 };
      if (result.exitCode === 86)
        return {
          ok: false,
          detail: "The remote checkout must be clean at the PR head before and after the checks.",
        };
      if (result.timedOut) return { ok: false, detail: checkFailureDetail(check, { kind: "timeout" }) };
      return result.exitCode === 0
        ? { ok: true, detail: "" }
        : {
            ok: false,
            detail: checkFailureDetail(check, {
              kind: "exit",
              code: result.exitCode,
              output: result.output,
            }),
          };
    });
  };
}
