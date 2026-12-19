import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ROBLOX_PROJECT_MARKERS,
  type RobloxStudioDetection,
  type RobloxTool,
  type RobloxToolchainReport,
  type RobloxToolId,
  robloxToolchainState,
} from "@codeden/contracts";
import { runBounded, scanProject, which } from "./paths";

/** How long a report is reused before the machine is probed again (no polling in between). */
export const ROBLOX_CACHE_TTL_MS = 60_000;
const CACHE_MAX = 32;
const cache = new Map<string, { at: number; report: RobloxToolchainReport }>();

/** Forget cached reports (tests, and the runner's own shutdown). */
export function clearRobloxToolchainCache(): void {
  cache.clear();
}

interface DetectOptions {
  /** Probe again instead of answering from the cache. */
  refresh?: boolean;
  /** Environment the tool lookup reads (tests put fake tools on PATH). */
  env?: NodeJS.ProcessEnv;
}

interface ToolDef {
  id: RobloxToolId;
  label: string;
  names: string[];
  versionArgs: string[];
}

const TOOLS: ToolDef[] = [
  { id: "rojo", label: "Rojo", names: ["rojo"], versionArgs: ["--version"] },
  { id: "luau", label: "Luau CLI", names: ["luau"], versionArgs: ["--version"] },
  {
    id: "luau-analyze",
    label: "Luau analyzer",
    names: ["luau-analyze"],
    versionArgs: ["--version"],
  },
  {
    id: "luau-lsp",
    label: "Luau language server",
    names: ["luau-lsp"],
    versionArgs: ["--version"],
  },
  { id: "stylua", label: "StyLua", names: ["stylua"], versionArgs: ["--version"] },
  { id: "selene", label: "Selene", names: ["selene"], versionArgs: ["--version"] },
  { id: "rokit", label: "Rokit", names: ["rokit"], versionArgs: ["--version"] },
  { id: "aftman", label: "Aftman", names: ["aftman"], versionArgs: ["--version"] },
  { id: "lune", label: "Lune", names: ["lune"], versionArgs: ["--version"] },
];

/** Most project markers a report keeps. */
const MARKER_LIMIT = 8;

const MARKERS: ReadonlySet<string> = new Set(ROBLOX_PROJECT_MARKERS);

/** A Rojo project file, a place file or one of the named markers. */
function isMarker(path: string): boolean {
  const name = path.split("/").pop() ?? path;
  return MARKERS.has(name) || /\.project\.json$/i.test(name) || /\.rbxlx?$/i.test(name);
}

/**
 * The Studio install at its documented location, read-only. Studio runs only on Windows and
 * macOS; the MCP launcher is `mcp.bat` on Windows and `StudioMCP` in the app bundle on macOS.
 */
function detectStudio(env: NodeJS.ProcessEnv): RobloxStudioDetection {
  const launcher =
    process.platform === "win32"
      ? join(env.LOCALAPPDATA ?? "", "Roblox", "mcp.bat")
      : process.platform === "darwin"
        ? "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP"
        : null;
  if (launcher && existsSync(launcher)) return { found: true, mcpLauncher: launcher };
  return { found: false, mcpLauncher: null };
}

async function detect(root: string, env: NodeJS.ProcessEnv): Promise<RobloxToolchainReport> {
  const scan = scanProject(root);
  const projectFiles = scan.files.filter(isMarker).slice(0, MARKER_LIMIT);

  const tools: RobloxTool[] = [];
  for (const def of TOOLS) {
    const path = which(def.names, env);
    if (!path) continue;
    tools.push({
      id: def.id,
      label: def.label,
      path,
      version: await runBounded(path, def.versionArgs),
    });
  }

  const hasRojo = tools.some((t) => t.id === "rojo");
  const hasLuau = tools.some((t) => t.id === "luau" || t.id === "luau-analyze");
  const state = robloxToolchainState({
    hasRojo,
    hasLuau,
    hasProjectFiles: projectFiles.length > 0,
  });
  const studio = detectStudio(env);

  const notes: string[] = [];
  const rojo = tools.find((t) => t.id === "rojo");
  notes.push(
    rojo
      ? "Rojo found: `rojo serve` syncs the project into Studio and `rojo build` writes a place file."
      : "Rojo not found: no file sync or headless build here. CodeDen never installs it.",
  );
  notes.push(
    hasLuau
      ? "Luau CLI found: `luau` runs scripts and `luau-analyze` type-checks them outside Studio."
      : "No Luau CLI found: scripts can only run inside Studio.",
  );
  const editors = tools.filter(
    (t) => t.id === "luau-lsp" || t.id === "stylua" || t.id === "selene",
  );
  if (editors.length > 0) {
    notes.push(
      `Editor tooling on PATH (${editors.map((t) => t.label).join(", ")}): checks and formats; it does not change the state.`,
    );
  }
  notes.push(
    studio.found
      ? `Studio MCP launcher found at ${studio.mcpLauncher}: enable it in Studio (Assistant > Manage MCP Servers) and connect a client.`
      : "No Studio MCP launcher at its documented location: Studio is not installed here, and CodeDen never installs it.",
  );
  if (scan.truncated) {
    notes.push(
      "Project scan hit its depth or file bound: a marker deeper in the tree may be missed.",
    );
  }
  if (state === "project-only") {
    notes.push(
      "Roblox/Rojo project files found, but no Rojo or Luau tool is on PATH: nothing can build or check the project here.",
    );
  }
  if (state === "nothing-detected") {
    notes.push("No Roblox/Rojo project files and no Rojo or Luau tools found.");
  }

  return {
    cwd: root,
    state,
    projectFiles,
    tools,
    studio,
    notes,
    checkedAt: Date.now(),
    cached: false,
  };
}

/**
 * Bounded, read-only detection of the Roblox toolchain for a project folder
 * (docs/roblox-toolchain.md): Roblox/Rojo project markers, Rojo and Luau tools on PATH, editor
 * tooling and the Studio MCP launcher. It never installs, downloads or signs in to anything;
 * the report is cached for a minute.
 */
export async function detectRobloxToolchain(
  cwd: string,
  opts: DetectOptions = {},
): Promise<RobloxToolchainReport> {
  const root = resolve(cwd);
  const cached = cache.get(root);
  if (!opts.refresh && cached && Date.now() - cached.at < ROBLOX_CACHE_TTL_MS) {
    return { ...cached.report, cached: true };
  }
  const report = await detect(root, opts.env ?? process.env);
  cache.delete(root);
  cache.set(root, { at: Date.now(), report });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return report;
}
