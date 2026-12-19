import { z } from "zod";

/**
 * Named states of the Rojo/Luau detection slice (docs/roblox-toolchain.md, Source G2). The
 * state describes what can run on this machine, never the quality of the project:
 * - `rojo-luau-ready`: Rojo and a Luau CLI (`luau` or `luau-analyze`) are on PATH.
 * - `rojo-only`: Rojo is on PATH, no Luau CLI is.
 * - `luau-only`: a Luau CLI is on PATH, Rojo is not.
 * - `project-only`: Roblox or Rojo project files were found, but neither tool is on PATH.
 * - `nothing-detected`: no project files and neither tool.
 *
 * Editor tooling (luau-lsp, StyLua, Selene) is reported in `tools` but does not change the
 * state: it checks and formats, it does not sync or run the game.
 */
export const RobloxToolchainState = z.enum([
  "rojo-luau-ready",
  "rojo-only",
  "luau-only",
  "project-only",
  "nothing-detected",
]);
export type RobloxToolchainState = z.infer<typeof RobloxToolchainState>;

/** The Rojo/Luau tools the detection looks up on PATH, in report order. */
export const RobloxToolId = z.enum([
  "rojo",
  "luau",
  "luau-analyze",
  "luau-lsp",
  "stylua",
  "selene",
  "rokit",
  "aftman",
  "lune",
]);
export type RobloxToolId = z.infer<typeof RobloxToolId>;

/** One tool found on the runner's machine. */
export const RobloxTool = z.object({
  id: RobloxToolId,
  /** What it is, for the UI. */
  label: z.string(),
  /** The executable as found on PATH (absolute). */
  path: z.string(),
  /**
   * Its version line from a bounded, read-only `--version` probe; null when the probe did not
   * answer (tool present but version unverified, never "absent").
   */
  version: z.string().nullable(),
});
export type RobloxTool = z.infer<typeof RobloxTool>;

/** The Roblox Studio installation found on this machine, if any. */
export const RobloxStudioDetection = z.object({
  found: z.boolean(),
  /** The documented MCP launcher (`mcp.bat` on Windows, `StudioMCP` on macOS), when it exists. */
  mcpLauncher: z.string().nullable(),
});
export type RobloxStudioDetection = z.infer<typeof RobloxStudioDetection>;

/**
 * What a bounded, read-only probe of the runner's machine and a project folder found for the
 * Roblox toolchain. Nothing is installed, downloaded or signed in to by it.
 */
export const RobloxToolchainReport = z.object({
  /** The folder inspected (absolute). */
  cwd: z.string(),
  state: RobloxToolchainState,
  /** Roblox/Rojo project markers found, relative to `cwd` (bounded, sorted). */
  projectFiles: z.array(z.string()),
  /** Tools found on PATH; empty when none. */
  tools: z.array(RobloxTool),
  /** The Studio install, checked read-only at its documented locations. */
  studio: RobloxStudioDetection,
  /** Why the state is what it is and what to do next; never an install command. */
  notes: z.array(z.string()),
  /** When the probes last ran (epoch ms). */
  checkedAt: z.int(),
  /** Whether this answer came from the runner's cache rather than fresh probes. */
  cached: z.boolean(),
});
export type RobloxToolchainReport = z.infer<typeof RobloxToolchainReport>;

/**
 * The file names that make a folder a Roblox/Rojo project. `*.project.json` and place files
 * (`*.rbxl`, `*.rbxlx`) are recognized by extension in addition to these exact names.
 */
export const ROBLOX_PROJECT_MARKERS = [
  "default.project.json",
  "sourcemap.json",
  ".luaurc",
  "wally.toml",
  "rokit.toml",
  "aftman.toml",
  "stylua.toml",
  ".stylua.toml",
  "selene.toml",
] as const;

/** The state from what was found. Tools decide it first; project files only when none were. */
export function robloxToolchainState(input: {
  hasRojo: boolean;
  hasLuau: boolean;
  hasProjectFiles: boolean;
}): RobloxToolchainState {
  if (input.hasRojo && input.hasLuau) return "rojo-luau-ready";
  if (input.hasRojo) return "rojo-only";
  if (input.hasLuau) return "luau-only";
  return input.hasProjectFiles ? "project-only" : "nothing-detected";
}
