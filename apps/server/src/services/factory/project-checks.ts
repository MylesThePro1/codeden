import {
  checkLabel,
  checksOf,
  checkTimeoutMs,
  type FactoryItem,
  type FactoryTuning,
  type ProjectCheck,
  type ProjectChecksMode,
  type RunnerCommandResult,
  type Session,
  usesProjectChecks,
} from "@codeden/contracts";
import { errorMessage } from "../errors";
import { readProjectConfig } from "../projects/project-config";
import type { MachinePressure } from "../sessions/machine-pressure";
import { machinePressureMessage } from "../sessions/machine-pressure";
import type { FactoryContext } from "./context";

/**
 * The project's own checks in the factory's merge gate (§10.1, `FactoryTuning.projectChecks`):
 * frozen on the item when its builder starts, from the project's main checkout (never a
 * worktree, so a pull request that edits `.codeden/project.json` can't weaken its own gate),
 * run on the PR head through the `check.run` rail in the project's shared build lane, and
 * shown on the Tests merge check with a failing command named.
 */

/** What the Tests check shows about the project checks of one verification pass. */
export interface ProjectChecksGate {
  mode: ProjectChecksMode;
  /** The frozen checks as their labels, in order. */
  commands: string[];
  /** How the run went; null while it hasn't run (or is running). */
  result: { ok: boolean; detail: string } | null;
  /** While there is no result: what it waits for (a build slot, the worktree). */
  waiting: string | null;
}

/** A run in progress: its place in the build line once it has one. */
interface Running {
  running: true;
  place: number | null;
  pressure?: MachinePressure;
}

/** Results per item and head commit (in memory: a restart runs them again). */
const results = new Map<string, Running | { ok: boolean; detail: string }>();

/** The cache key: a new head, builder, runner or check list is a new run. */
function keyOf(
  item: FactoryItem,
  head: string | null,
  builder: Session | undefined,
  frozen: ProjectCheck[],
): string {
  return JSON.stringify([
    item.id,
    head ?? "",
    builder?.id ?? null,
    builder?.runnerId ?? null,
    frozen,
  ]);
}

/**
 * Freeze the project's checks on an item whose builder starts, read from the project's main
 * checkout. Nothing when the setting is off: then the item never carries any.
 */
export function freezeProjectChecks(
  ctx: Pick<FactoryContext, "store">,
  project: { path: string },
  item: FactoryItem,
  tuning: FactoryTuning,
): void {
  if (!usesProjectChecks(tuning)) return;
  const frozen = checksOf(readProjectConfig(project.path));
  if (JSON.stringify(item.projectChecks) === JSON.stringify(frozen)) return;
  ctx.store.updateItem(item.id, (i) => ({ ...i, projectChecks: frozen }));
}

/**
 * The project checks for one verification pass. `usable` says the builder's worktree is
 * settled (exists, no turn running, no conflict): until then nothing starts, and the check is
 * pending, never skipped. A run already going for this head is joined, never duplicated.
 */
export function projectChecksGate(
  ctx: FactoryContext,
  project: { id: string },
  item: FactoryItem,
  builder: Session | undefined,
  head: string | null,
  mode: ProjectChecksMode,
  usable: boolean,
): ProjectChecksGate | null {
  if (mode === "off") return null;
  const frozen = item.projectChecks;
  const commands = frozen.map(checkLabel);
  if (frozen.length === 0) return { mode, commands, result: null, waiting: null };
  const key = keyOf(item, head, builder, frozen);
  let entry = results.get(key);
  if (!entry && usable && builder && ctx.runCheck) {
    const running: Running = { running: true, place: null };
    results.set(key, running);
    void runFrozenChecks(ctx, project, builder, frozen, running)
      .then((result) => {
        if (result) results.set(key, result);
        else results.delete(key);
      })
      .catch((error: unknown) => {
        ctx.log?.(`factory: project checks for ${item.id}: ${errorMessage(error)}`);
        results.delete(key);
      });
    entry = running;
  }
  if (!entry)
    return {
      mode,
      commands,
      result: null,
      waiting: usable
        ? "Project checks are starting"
        : "Project checks wait for the builder's worktree",
    };
  if ("running" in entry)
    return {
      mode,
      commands,
      result: null,
      waiting:
        entry.place === null
          ? "Project checks are running"
          : `Waiting for a build slot (${entry.place === 1 ? "next in line" : `${entry.place} in line`})${entry.pressure ? `; ${machinePressureMessage(entry.pressure)}` : ""}`,
    };
  return { mode, commands, result: entry, waiting: null };
}

/**
 * Run the frozen checks in order, holding one build slot of the project for the whole list
 * (shared with session checks, `build-lanes.ts`). Null when the runner or worktree couldn't run
 * one: the run is retried on a later tick rather than failing the item.
 */
async function runFrozenChecks(
  ctx: FactoryContext,
  project: { id: string },
  builder: Session,
  frozen: ProjectCheck[],
  running: Running,
): Promise<{ ok: boolean; detail: string } | null> {
  const ticket = ctx.lanes.take(project.id, (place) => {
    running.place = place.project;
    running.pressure = place.pressure;
  });
  try {
    if (!(await ticket.granted)) return null;
    running.place = null;
    running.pressure = undefined;
    for (const check of frozen) {
      const label = checkLabel(check);
      const result: RunnerCommandResult<"check.run"> | null =
        (await ctx.runCheck?.(builder, check)) ?? null;
      if (!result || result.cancelled) return null;
      if (result.timedOut)
        return {
          ok: false,
          detail: `Project check timed out: \`${label}\` after ${Math.round(checkTimeoutMs(check) / 1000)}s`,
        };
      if (result.exitCode !== 0)
        return {
          ok: false,
          detail: `Project check failed: \`${label}\` (exit ${result.exitCode ?? "?"})${tail(result.output)}`,
        };
    }
    const noun = frozen.length === 1 ? "check" : "checks";
    return { ok: true, detail: `${frozen.length} project ${noun} passed` };
  } finally {
    ticket.release();
  }
}

/** The end of a check's output, one line, for the check's detail. */
function tail(output: string | undefined): string {
  const line = (output ?? "")
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-1)[0]
    ?.trim();
  if (!line) return "";
  const cut = line.length > 300 ? `${line.slice(0, 299)}…` : line;
  return `: ${cut}`;
}
