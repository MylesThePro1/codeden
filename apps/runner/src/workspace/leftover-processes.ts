import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import type { BrowserCommandHandlers } from "../browser/handlers";
import { CommandError } from "../errors";
import { type StopBuildDaemonsOptions, stopBuildDaemons } from "../process/build-daemons";
import { cutOffByStop } from "../process/cut-off";
import type { ProcessRow } from "../process/inside";
import type { ProcessSupervisor } from "../process/supervisor";
import { processTable } from "../process/table";
import {
  type EndProcessesOptions,
  endProcessesInside,
  processesStillInside,
  runnerDescendants,
} from "../process/worktree-processes";
import type { TerminalHost } from "../pty/terminal-host";
import { isInside } from "../util/paths";
import { type DockerCli, hasComposeFile, removeComposeLeftovers } from "./compose";
import { cleanupOf } from "./ignored";
import { readProjectConfig } from "./project-config";
import { assertRemovable, removeWorkspace } from "./removal";
import { runTeardown } from "./teardown";
import { isManagedWorktreePath } from "./trash";

export interface LeftoverContext {
  home: string;
  /** Managed workspaces roots beyond `<home>/wt` (#172). */
  roots?: readonly string[];
  supervisor: Pick<ProcessSupervisor, "list">;
  /** Working directories of the hosted sessions, by session id. */
  cwds: () => Map<string, string>;
  log?: (message: string) => void;
  /** Reads the process table and ends process trees (tests). */
  processes?: Pick<EndProcessesOptions, "table" | "kill">;
  /** Reads build daemon states and ends them (tests). */
  builds?: Pick<StopBuildDaemonsOptions, "status" | "kill">;
}

/**
 * A session stopping on Windows, from just before it stops until the process table has been read
 * again. Every stop opens one; `overlapped` is set when another stop was open at any time
 * meanwhile, since what that one's agent left would also be cut off from the runner's tree.
 */
interface StopSpan {
  overlapped: boolean;
}

const openStops = new Set<StopSpan>();

function openStop(): StopSpan {
  const span = { overlapped: openStops.size > 0 };
  for (const other of openStops) other.overlapped = true;
  openStops.add(span);
  return span;
}

/**
 * Stop a session, then end what its agent left running in its worktree (a dev server started
 * through the agent's shell outlives the agent). Only for a session in its own CodeDen worktree
 * (`<home>/wt/<project>/<session>`), never the repository root or a folder another hosted
 * session works in. The user's terminals there keep running.
 *
 * Windows doesn't report working directories, so there what the stop cuts off from the
 * runner's process tree counts as running in the worktree (`cutOffByStop`), unless another stop
 * overlapped this one: then only executables and command lines tell.
 */
export async function stopWithLeftovers(
  ctx: LeftoverContext,
  sessionId: string,
  stop: () => Promise<void>,
): Promise<void> {
  const cwds = ctx.cwds();
  const cwd = cwds.get(sessionId);
  const own =
    cwd !== undefined &&
    isManagedWorktreePath(ctx.home, cwd, ctx.roots) &&
    ![...cwds].some(
      ([id, other]) => id !== sessionId && (isInside(cwd, other) || isInside(other, cwd)),
    );
  const windows = process.platform === "win32";
  const table = ctx.processes?.table ?? processTable;
  // Every stop on Windows opens a span, also one that ends nothing, so overlaps are known.
  const span = windows ? openStop() : undefined;
  try {
    // Where an orphan is adopted by another process (Linux, macOS), remember what the agent
    // started while it still runs. On Windows an orphan keeps its parent's pid: the table from
    // before the stop shows which branches the stop cuts off from the runner.
    const seen = own && !windows ? await runnerDescendants(table) : undefined;
    const tracked = new Set(ctx.supervisor.list().map((p) => p.pid));
    const before = own && span ? await table().catch(() => undefined) : undefined;
    await stop();
    if (!own || cwd === undefined) return;
    // One table read serves both cleanups, on every platform when the session's own worktree
    // is stopping: once it is read, a stop from now on can't cut off anything it shows. On
    // Linux and macOS there is no before-table or cut-off set, so build-daemon ownership
    // comes from `seen` alone.
    const after = await table().catch(() => undefined);
    if (span) openStops.delete(span);
    const cutFor = (rows: readonly ProcessRow[]): ReadonlySet<number> =>
      before && span && !span.overlapped
        ? cutOffByStop({ before, after: rows, runnerPid: process.pid, tracked })
        : new Set();
    await endProcessesInside(cwd, {
      home: ctx.home,
      seen,
      spare: ctx.supervisor.list().map((p) => p.pid),
      log: ctx.log,
      ...ctx.processes,
      ...(after ? { table: async () => after } : {}),
      ...(before ? { inside: cutFor } : {}),
    });
    // Build daemons outlive the agent that started them and live outside the worktree (a
    // Gradle or Kotlin daemon in the user's home), so the folder rules never see them.
    // Ownership is `seen` plus whatever this stop cut off; on Windows an overlapping stop
    // leaves the cut-off set empty, so build-daemon cleanup is skipped then, since whose
    // agent started a daemon can't be told apart.
    if (after)
      await stopBuildDaemons({
        cwd,
        rows: after,
        owned: new Set([...(seen ?? []), ...cutFor(after)]),
        log: ctx.log,
        ...ctx.builds,
      });
  } finally {
    if (span) openStops.delete(span);
  }
}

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
  /** Reads the process table and ends process trees (tests). */
  processes?: Pick<EndProcessesOptions, "table" | "kill">;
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
    const removing = { home: ctx.home, log: ctx.log, removing: true, ...ctx.processes };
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
    const holders = await processesStillInside(cmd.path, ctx.processes?.table);
    if (holders.length === 0) throw error;
    const named = holders.slice(0, 5).join(", ") + (holders.length > 5 ? ", ..." : "");
    throw new CommandError(error.code, `${error.message} Still running there: ${named}.`);
  }
}
