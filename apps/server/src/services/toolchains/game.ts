import { type GameMachineReport, type GameToolchainReport, gameBuildOf } from "@codeden/contracts";
import { type RunnerPort, runnerErrorCode } from "../runner-port";

/** The project fields game detection needs (a `Project` satisfies it). */
export interface GameProjectRef {
  id: string;
  name: string;
  path: string;
}

/** A report for a folder the runner cannot see: nothing detected, and why. */
function unseenReport(cwd: string, note: string): GameMachineReport {
  return {
    cwd,
    engines: [],
    dcc: { blender: null, reaper: null },
    gitLfs: { found: false, version: null, attributes: false },
    middleware: [],
    shaderCompilers: [],
    profilers: [],
    platforms: [],
    notes: [note],
    checkedAt: Date.now(),
    cached: false,
  };
}

/**
 * One project's report from what the machine probe found: the brief's `gameBuild` is the
 * strongest engine capability, and `reasons` are that engine's own (or why nothing can build).
 */
export function projectGameReport(
  project: GameProjectRef,
  machine: GameMachineReport,
): GameToolchainReport {
  const primary = machine.engines.find((e) => e.build !== "unavailable") ?? machine.engines[0];
  return {
    projectId: project.id,
    projectName: project.name,
    dir: machine.cwd,
    // Engines only: a homebrew platform toolchain (devkitPro, GDK) is its own entry below.
    gameBuild: gameBuildOf(machine.engines),
    reasons: primary?.reasons ?? machine.platforms[0]?.reasons ?? machine.notes,
    engines: machine.engines,
    dcc: machine.dcc,
    gitLfs: machine.gitLfs,
    middleware: machine.middleware,
    shaderCompilers: machine.shaderCompilers,
    profilers: machine.profilers,
    platforms: machine.platforms,
    notes: machine.notes,
    checkedAt: machine.checkedAt,
    cached: machine.cached,
  };
}

/**
 * Bounded, read-only game toolchain detection for a project (docs/game-toolchain.md): the
 * probe runs on the runner that owns the machine (it looks at PATH and the project folder),
 * cached there for a minute until `refresh`. Nothing is installed, downloaded or licensed.
 */
export class GameToolchain {
  constructor(private readonly deps: { runner: RunnerPort }) {}

  async detect(
    project: GameProjectRef,
    opts: { refresh?: boolean } = {},
  ): Promise<GameToolchainReport> {
    try {
      const machine = await this.deps.runner.request(
        {
          name: "game.detect",
          cwd: project.path,
          ...(opts.refresh ? { refresh: true } : {}),
        },
        60_000,
      );
      return projectGameReport(project, machine);
    } catch (error) {
      // A project on another machine's disk (or a deleted folder): a named reason, not a 500.
      if (runnerErrorCode(error) === "cwd_missing") {
        return projectGameReport(
          project,
          unseenReport(
            project.path,
            "The project folder is not on the machine running CodeDen's runner.",
          ),
        );
      }
      throw error;
    }
  }
}
