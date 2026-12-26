import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import type { BrowserCommandHandlers } from "../browser/handlers";
import { CommandError } from "../errors";
import type { ProcessSupervisor } from "../process/supervisor";
import { endProcessesInside, processesStillInside } from "../process/worktree-processes";
import type { TerminalHost } from "../pty/terminal-host";
import { type DockerCli, hasComposeFile, removeComposeLeftovers } from "./compose";
import { cleanupOf } from "./ignored";
import { readProjectConfig } from "./project-config";
import { assertRemovable, removeWorkspace } from "./removal";
import { runTeardown } from "./teardown";

/** How long a removal waits for Compose projects to be taken down (the server allows 2 minutes). */
const COMPOSE_WAIT_MS = 60_000;

export interface RemoveContext {
  home: string;
  /** Managed workspaces roots beyond `<home>/wt` (#172). */
  roots?: readonly string[];
  supervisor: Pick<ProcessSupervisor, "killUnder" | "runShell">;
  terminals: Pick<TerminalHost, "closeUnder">;
  /** The sessions' browser contexts, closed with a release (they hold the folder too). */
  browser?: Pick<BrowserCommandHandlers, "has" | "closeSession">;
  log?: (message: string) => void;
  /** Takes down Compose projects started in the worktree (#704); null: never (sandboxes, tests). */
  docker?: DockerCli | null;
}

/**
 * Close what holds a worktree without removing it: its terminals, the sessions' browser
 * contexts, and the processes the runner supervises under it. Counts what was closed, so the
 * owner is told exactly that instead of a bare "in use".
 */
export async function freeWorkspace(
  path: string,
  sessionIds: readonly string[],
  ctx: {
    terminals: Pick<TerminalHost, "closeUnder">;
    browser?: Pick<BrowserCommandHandlers, "has" | "closeSession">;
    supervisor: Pick<ProcessSupervisor, "killUnder">;
  },
): Promise<{ terminals: number; browsers: number }> {
  const terminals = await ctx.terminals.closeUnder(path);
  let browsers = 0;
  for (const id of sessionIds) {
    if (!ctx.browser?.has?.(id)) continue;
    await ctx.browser.closeSession(id);
    browsers++;
  }
  await ctx.supervisor.killUnder(path);
  return { terminals, browsers };
}

/**
 * `workspace.remove` as the runner runs it. Refuses first, so a kept worktree's terminals and
 * processes keep running. Then closes its terminals and ends what agents left running in it (on
 * Windows, where that keeps the folder from being moved, also what an agent started before the
 * runner restarted: `removing`), takes down the Docker Compose projects started in it (#704:
 * only a worktree with a Compose file can have any), and deletes it.
 * When something still holds the folder, the error names what runs there.
 */
export async function removeWithLeftovers(
  cmd: RunnerCommandOf<"workspace.remove">,
  ctx: RemoveContext,
): Promise<RunnerCommandResult<"workspace.remove">> {
  // The project's own folder is the source of its cleanup declaration, never the worktree's
  // copy (the same rule as hooks): an agent can't widen what its worktree lets CodeDen delete.
  const { config, error } = await readProjectConfig(cmd.repoPath);
  if (error) ctx.log?.(`cleanup: ${error}`);
  const cleanup = cleanupOf(config);
  const info = await assertRemovable(cmd, ctx.home, ctx.roots, cleanup);
  await freeWorkspace(cmd.path, cmd.users ?? [], ctx);
  if (info.state !== "missing") {
    if (ctx.docker !== null && (await hasComposeFile(cmd.path))) {
      const { docker, log } = ctx;
      const home = resolve(ctx.home);
      const compose = removeComposeLeftovers({
        home,
        removing: resolve(cmd.path),
        docker,
        log,
        roots: ctx.roots,
      });
      // A slow Docker finishes in the background: the removal stays within the server's deadline.
      await Promise.race([compose, delay(COMPOSE_WAIT_MS, undefined, { ref: false })]);
    }
    const removing = { home: ctx.home, log: ctx.log, removing: true };
    await endProcessesInside(cmd.path, removing);
  }
  const teardown =
    info.state !== "missing" && cleanup.teardown.length > 0
      ? await runTeardown(cmd.path, cleanup.teardown, {
          supervisor: ctx.supervisor,
          log: ctx.log,
        })
      : undefined;
  try {
    const result = await removeWorkspace(cmd, ctx.home, ctx.log, ctx.roots, cleanup);
    return teardown ? { ...result, teardown } : result;
  } catch (error) {
    if (!(error instanceof CommandError) || error.code !== "worktree_in_use") throw error;
    const holders = await processesStillInside(cmd.path);
    if (holders.length === 0) throw error;
    const named = holders.slice(0, 5).join(", ") + (holders.length > 5 ? ", ..." : "");
    throw new CommandError(error.code, `${error.message} Still running there: ${named}.`);
  }
}
