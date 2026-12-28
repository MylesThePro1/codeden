import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { parse } from "node:path";
import { promisify } from "node:util";
import {
  CODEDEN_VERSION,
  configuredWorktreesProblem,
  resolveWorktreesDir,
  type SetupCheck,
  type WorktreesSource,
} from "@codeden/contracts";
import {
  CLAUDE_SDK_VERSION,
  claudeSdkSource,
  importClaudeSdkFrom,
  installClaudeSdk,
  isClaudeSdkInstalled,
} from "@codeden/providers";
import {
  checkSetup,
  gpuDoctorRow,
  homePaths,
  installProblem,
  linkedComponent,
  listInstalled,
  packageRoot,
  probeGpu,
  projectTypeChecksWarning,
  readLiveRunnerLock,
  readPointer,
  SettingsStore,
} from "@codeden/server";
import type { LaunchInfo } from "./launcher";
import { findRunningServer } from "./running";

const MARK: Record<SetupCheck["state"], string> = {
  ok: "ok",
  warning: "!!",
  missing: "--",
  error: "xx",
};

/** Native dependencies (§16) and what breaks without them. */
const NATIVE: Array<[label: string, module: string, purpose: string]> = [
  ["Terminals", "node-pty", "the terminal panel is"],
  ["Keychain", "@napi-rs/keyring", "saved API keys are"],
];

/** Why a native module cannot load here, or null when it loads. */
function loadError(mod: string): string | null {
  try {
    createRequire(import.meta.url)(mod);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.split(/\r?\n/)[0] ?? "error";
  }
}

/** The "Claude Code support" row: the on-demand Claude Agent SDK, loaded to prove it works. */
async function claudeSupport(depsDir: string): Promise<[string, string]> {
  if (claudeSdkSource() === "workspace") return ["ok", `SDK ${CLAUDE_SDK_VERSION} (workspace)`];
  if (!isClaudeSdkInstalled(depsDir)) {
    return ["--", "not installed yet; installs on first use, or run `codeden doctor --install`"];
  }
  try {
    await importClaudeSdkFrom(depsDir);
    return ["ok", `SDK ${CLAUDE_SDK_VERSION} in ${depsDir}`];
  } catch (error) {
    return ["xx", `installed but does not load: ${error instanceof Error ? error.message : error}`];
  }
}

/** `codeden doctor --install`: install Claude Code support now, printing npm's progress. */
async function installClaudeSupport(depsDir: string): Promise<boolean> {
  if (claudeSdkSource() === "workspace" || isClaudeSdkInstalled(depsDir)) return true;
  console.log(`Installing Claude Code support into ${depsDir} ...`);
  try {
    await installClaudeSdk({ depsDir, onProgress: (line) => console.log(`  ${line}`) });
    return true;
  } catch (error) {
    console.error(
      `Claude Code support could not be installed: ${error instanceof Error ? error.message : error}`,
    );
    console.error(
      "Check your network and npm configuration, then run `codeden doctor --install` again.",
    );
    return false;
  }
}

const execFileAsync = promisify(execFile);
const SOURCE_LABEL: Record<WorktreesSource, string> = {
  env: "CODEDEN_WORKTREES",
  setting: "Settings → Storage & runners",
  default: "default",
};

/**
 * The `Workspaces` doctor row (#172): where new session workspaces go and, on
 * Windows, whether that folder is on a Dev Drive. A Dev Drive is a ReFS volume
 * whose Defender scanning happens in the background, so installs and builds
 * there are much faster; a folder link to it is not a substitute (git resolves
 * the link while CodeDen stores the linked path).
 */
export function workspacesRow(opts: {
  dir: string;
  source: WorktreesSource;
  linked: string | null;
  problem: string | null;
  platform: string;
  volumeFs?: string | null;
}): [string, string, string] {
  if (opts.problem) return ["xx", "Workspaces", opts.problem];
  if (opts.linked)
    return [
      "xx",
      "Workspaces",
      `${opts.dir} goes through a folder link at ${opts.linked}; point ${SOURCE_LABEL[opts.source]} at the real folder instead of linking <home>/wt`,
    ];
  const where = `${opts.dir} (${SOURCE_LABEL[opts.source]})`;
  if (opts.platform !== "win32") return ["--", "Workspaces", where];
  if (opts.volumeFs && /^refs$/i.test(opts.volumeFs.trim()))
    return ["ok", "Workspaces", `${where} — on a Dev Drive (ReFS volume)`];
  if (opts.volumeFs)
    return [
      "!!",
      "Workspaces",
      `${where} — not on a Dev Drive (${opts.volumeFs.trim()} volume); on Windows, a Dev Drive makes workspace installs and builds much faster: create one and point CODEDEN_WORKTREES or Settings → Storage & runners at a folder on it (do not junction <home>/wt to it)`,
    ];
  return ["--", "Workspaces", `${where} — could not check whether its volume is a Dev Drive`];
}

/** Filesystem of the volume holding `dir` on Windows (`Get-Volume`), or null. */
async function volumeFilesystem(dir: string): Promise<string | null> {
  const letter = /^([a-z]):/i.exec(parse(dir).root)?.[1];
  if (!letter) return null;
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-Volume -DriveLetter '${letter.toUpperCase()}').FileSystem`,
      ],
      { timeout: 8_000, windowsHide: true },
    );
    return stdout.trim().split(/\r?\n/)[0] ?? null;
  } catch {
    return null;
  }
}

/** The effective workspaces row for this home: env > setting > `<home>/wt` (#172). */
async function workspacesDoctorRow(
  home: string,
  settingsFile: string,
): Promise<[string, string, string]> {
  const setting = SettingsStore.read(settingsFile).worktrees.directory;
  const resolved = resolveWorktreesDir({ home, setting, env: process.env.CODEDEN_WORKTREES });
  const raw =
    resolved.source === "env"
      ? process.env.CODEDEN_WORKTREES
      : resolved.source === "setting"
        ? setting
        : null;
  const problem = raw ? configuredWorktreesProblem(raw, home) : null;
  const linked = problem ? null : linkedComponent(resolved.dir, home);
  const volumeFs =
    process.platform === "win32" && !problem && !linked
      ? await volumeFilesystem(resolved.dir)
      : null;
  return workspacesRow({
    dir: resolved.dir,
    source: resolved.source,
    linked,
    problem,
    platform: process.platform,
    volumeFs,
  });
}

/**
 * `codeden doctor`: diagnostics. Runs the same detection checks as the first-run setup
 * screen (§14): installed versions, logins and supported adapter versions, with the one
 * command that fixes each problem. Exits non-zero when CodeDen cannot run a session.
 */
export async function doctor(
  home: string,
  opts: { install?: boolean; launch?: LaunchInfo; sshHost?: string } = {},
): Promise<number> {
  const paths = homePaths(home);
  const installed = opts.install ? await installClaudeSupport(paths.deps) : true;
  const [status, server, gpu] = await Promise.all([
    checkSetup({ home }),
    findRunningServer(paths.serverLock),
    probeGpu(),
  ]);
  const runner = readLiveRunnerLock(paths.runnerLock);
  const worktrees = await workspacesDoctorRow(home, paths.settings);
  const sshHost = opts.sshHost ?? process.env.CODEDEN_SSH_HOST ?? null;
  const rows: Array<[string, string, string]> = [
    ["ok", "CodeDen", CODEDEN_VERSION],
    ...versionRows(home, opts.launch),
    [existsSync(home) ? "ok" : "--", "Data directory", home],
    worktrees,
    [
      server ? "ok" : "--",
      "Server",
      server ? `running on port ${server.port} (pid ${server.pid})` : "not running",
    ],
    [
      runner ? "ok" : "--",
      "Runner",
      runner ? `running on port ${runner.port} (pid ${runner.pid})` : "not running",
    ],
    gpuDoctorRow(gpu),
  ];
  // SSH transport (#276): the client must be installed, and, for a given host, `ssh <host> true`
  // must succeed using the user's own keys/agent.
  try {
    const { stdout, stderr } = await execFileAsync("ssh", ["-V"], { timeout: 5_000 });
    const version = (stderr || stdout).trim().split(/\r?\n/)[0];
    rows.push(["ok", "SSH", version || "ssh installed"]);
  } catch (error) {
    const message = error instanceof Error ? error.message.split(/\r?\n/)[0] : String(error);
    rows.push(["--", "SSH", `ssh not available: ${message}`]);
  }
  if (sshHost) {
    try {
      await execFileAsync("ssh", [sshHost, "true"], { timeout: 15_000 });
      rows.push(["ok", "SSH host", `${sshHost}: reachable`]);
    } catch (error) {
      const message = error instanceof Error ? error.message.split(/\r?\n/)[0] : String(error);
      rows.push(["xx", "SSH host", `${sshHost}: ${message}`]);
    }
  }
  for (const [label, mod, purpose] of NATIVE) {
    const error = loadError(mod);
    rows.push([error ? "xx" : "ok", label, error ? `${purpose} unavailable: ${error}` : mod]);
  }
  for (const check of status.checks) {
    const detail = [check.version, check.message].filter(Boolean).join(" - ");
    rows.push([MARK[check.state], check.label, detail]);
    if (check.id === "claude") {
      const [mark, text] = await claudeSupport(paths.deps);
      rows.push([mark, "Claude Code support", text]);
    }
  }
  // A detected project type in the folder doctor runs from, with no checks configured (#103):
  // empty checks look like passing checks, when really nothing ran. Silent otherwise.
  const projectWarning = projectTypeChecksWarning(process.cwd());
  if (projectWarning) rows.push(["!!", "Project checks", projectWarning]);
  for (const [mark, name, detail] of rows) console.log(`${mark}  ${name.padEnd(20)} ${detail}`);

  const fixes = status.checks.filter((c) => c.state !== "ok" && c.fix);
  if (fixes.length > 0) {
    console.log("\nTo fix:");
    for (const check of fixes) {
      const fix = check.fix as NonNullable<SetupCheck["fix"]>;
      console.log(`  ${check.label}: ${fix.command}${fix.url ? ` (${fix.url})` : ""}`);
    }
  }
  for (const warning of status.warnings) console.log(`\nWarning: ${warning.message}`);
  if (!status.ready) {
    console.log(
      "\nInstall and sign in to Claude Code, Codex or OpenCode: at least one agent provider is required.",
    );
  }
  const node = status.checks.find((c) => c.id === "node");
  const git = status.checks.find((c) => c.id === "git");
  return installed && status.ready && node?.state !== "missing" && git?.state !== "missing" ? 0 : 1;
}

/** Self-update rows (§16): the copy you ran, the installed versions and which one starts. */
function versionRows(home: string, launch?: LaunchInfo): Array<[string, string, string]> {
  const rows: Array<[string, string, string]> = [];
  if (launch) {
    const how = launch.kind === "source" ? "source checkout, never switches" : launch.kind;
    rows.push(["ok", "Launched copy", `${launch.binVersion} (${how}) ${launch.binEntry}`]);
    if (launch.warning) rows.push(["!!", "Launcher", launch.warning]);
  }
  const installed = listInstalled(home);
  rows.push([
    "ok",
    "Installed versions",
    installed.length === 0
      ? "none (updates install into <home>/app)"
      : installed
          .map((v) => `${v.version}${v.current ? " (current)" : ""}${v.valid ? "" : " (broken)"}`)
          .join(", "),
  ]);
  const pointer = readPointer(home);
  if (pointer) {
    const problem = installProblem(packageRoot(home, pointer.version), pointer.version);
    rows.push(
      problem
        ? [
            "xx",
            "Current version",
            `${pointer.version} can't start: ${problem}; run \`codeden update\``,
          ]
        : [
            "ok",
            "Current version",
            `${pointer.version} starts on launch (previous: ${pointer.previous ?? "none"})`,
          ],
    );
  }
  return rows;
}
