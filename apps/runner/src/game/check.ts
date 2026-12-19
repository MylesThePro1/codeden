import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  CHECK_OUTPUT_LIMIT,
  type GameCheckConfig,
  type GameMachineReport,
  gameCheckLabel,
} from "@codeden/contracts";
import { spawn as crossSpawn } from "cross-spawn";
import { childEnv } from "../process/env";
import type { ProcessSupervisor } from "../process/supervisor";
import { isInside } from "../util/paths";
import { detectGameToolchain } from "./detect";

/** How long, after a kill, to wait for the engine's exit before finishing anyway. */
const KILLED_GRACE_MS = 10_000;

export interface GameCheckResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  output: string;
  truncated: boolean;
}

/** An engine action resolved to an argv: no shell, so no quoting of preset names or paths. */
export interface ResolvedGameCheck {
  file: string;
  args: string[];
}

export type GameCheckResolution =
  | { run: ResolvedGameCheck }
  | { unavailable: string[]; reason: string };

const hostPlatform = () =>
  process.platform === "win32" ? "Win64" : process.platform === "darwin" ? "Mac" : "Linux";

/**
 * Resolve a game check to the argv it runs, from what detection found on this machine, or say
 * exactly why it cannot run here. Pure: tests pass a fake engine list. Never a shell line, so a
 * preset name or path with spaces (or quotes) reaches the engine as one argument.
 */
export function resolveGameCheck(
  config: GameCheckConfig,
  cwd: string,
  machine: Pick<GameMachineReport, "engines" | "dcc">,
): GameCheckResolution {
  if (config.engine === "blender") {
    const blender = machine.dcc.blender;
    if (!blender) {
      return {
        unavailable: [
          "Blender not found on PATH.",
          "CodeDen never installs DCC tools: install Blender yourself (GPL, free) and put it on PATH (docs/game-toolchain.md).",
        ],
        reason: "blender is unavailable",
      };
    }
    return {
      run: {
        file: blender.path,
        args: [
          "--background",
          "--python",
          config.script,
          ...(config.args.length > 0 ? ["--", ...config.args] : []),
        ],
      },
    };
  }
  const entry = machine.engines.find((e) => e.engine === config.engine);
  const unavailable = (reason: string): GameCheckResolution => ({
    unavailable: entry?.reasons ?? [
      `No ${config.engine} project detected in this folder.`,
      "CodeDen never installs engines: install it yourself and see docs/game-toolchain.md.",
    ],
    reason,
  });
  if (!entry || entry.build === "unavailable")
    return unavailable(`${config.engine} is unavailable`);
  const tool = entry.tool?.path;
  if (!tool) return unavailable(`${config.engine} build tool not found`);

  if (config.engine === "godot") {
    const args = ["--headless", "--path", cwd];
    if (config.action === "import") args.push("--import");
    else if (config.action === "check") args.push("--quit");
    else if (config.action === "script") args.push("-s", config.script as string);
    else args.push(`--${config.action}`, config.preset as string, config.output as string);
    return { run: { file: tool, args } };
  }
  if (config.engine === "unity") {
    const args = ["-batchmode", "-quit", "-nographics", "-projectPath", cwd];
    if (config.action === "build") args.push("-executeMethod", config.method as string);
    else args.push("-runTests", "-testPlatform", config.testPlatform ?? "EditMode");
    args.push("-logFile", "-");
    return { run: { file: tool, args } };
  }

  const uproject = entry.projectFiles.find((f) => f.toLowerCase().endsWith(".uproject"));
  if (!uproject) return unavailable("no .uproject found");
  const output = resolve(cwd, config.output);
  return {
    run: {
      file: tool,
      args: [
        "BuildCookRun",
        `-project=${resolve(cwd, uproject)}`,
        "-noP4",
        `-platform=${config.platform ?? hostPlatform()}`,
        `-clientconfig=${config.configuration ?? "Development"}`,
        "-build",
        "-cook",
        "-stage",
        "-pak",
        "-archive",
        `-archivedirectory=${output}`,
      ],
    },
  };
}

function failed(started: number, output: string): GameCheckResult {
  return {
    exitCode: 1,
    timedOut: false,
    cancelled: false,
    durationMs: Date.now() - started,
    output,
    truncated: false,
  };
}

interface ArgvOptions {
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
  label: string;
}

/** Run one argv without a shell (cross-spawn, which also runs .bat/.cmd safely on Windows). */
function runArgv(
  supervisor: ProcessSupervisor,
  file: string,
  args: string[],
  opts: ArgvOptions,
): Promise<GameCheckResult> {
  const started = Date.now();
  return new Promise((done) => {
    let output = "";
    let total = 0;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const child = crossSpawn(file, args, {
      cwd: opts.cwd,
      env: { ...childEnv(), ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    const pid = child.pid;
    if (pid !== undefined) supervisor.adopt({ pid, label: opts.label, cwd: opts.cwd });
    const onData = (data: Buffer) => {
      total += data.length;
      output = (output + data.toString("utf8")).slice(-CHECK_OUTPUT_LIMIT);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    const settle = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      opts.signal?.removeEventListener("abort", onAbort);
      if (pid !== undefined) supervisor.release(pid);
      done({
        exitCode: code,
        timedOut,
        cancelled,
        durationMs: Date.now() - started,
        output,
        truncated: total > output.length,
      });
    };
    let grace: NodeJS.Timeout | undefined;
    const kill = () => {
      if (pid !== undefined) void supervisor.kill(pid).catch(() => undefined);
      if (grace) clearTimeout(grace);
      grace = setTimeout(() => settle(null), KILLED_GRACE_MS);
      grace.unref?.();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    const onAbort = () => {
      cancelled = true;
      kill();
    };
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error: Error) => {
      onData(Buffer.from(`${error.message}\n`));
      settle(null);
    });
    child.once("close", (code: number | null) => settle(code));
  });
}

/**
 * One game check (docs/game-toolchain.md): resolve the engine action from detection on this
 * machine, then run its argv with streamed, bounded output. When the engine or build tool is
 * not here, nothing starts and the result says why (the exact blocker from detection).
 */
export async function runGameCheck(opts: {
  supervisor: ProcessSupervisor;
  cwd: string;
  config: GameCheckConfig;
  timeoutMs: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
}): Promise<GameCheckResult> {
  const started = Date.now();
  const config = opts.config;
  const label = gameCheckLabel(config);
  const report = await detectGameToolchain(opts.cwd);
  const resolved = resolveGameCheck(config, opts.cwd, report);
  if ("unavailable" in resolved) {
    return failed(
      started,
      `[codeden] game check (${label}): ${resolved.reason}. Nothing was started.\n` +
        resolved.unavailable.map((r) => `- ${r}`).join("\n") +
        "\n",
    );
  }
  // Exports and archives write under the project only; make the folder first (Godot requires it).
  if ((config.engine === "godot" || config.engine === "unreal") && config.output) {
    const dir = dirname(resolve(opts.cwd, config.output));
    if (!isInside(opts.cwd, dir) && dir !== resolve(opts.cwd))
      return failed(started, `[codeden] game check (${label}): output escapes the project.\n`);
    mkdirSync(dir, { recursive: true });
  }
  return runArgv(opts.supervisor, resolved.run.file, resolved.run.args, {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.env ? { env: opts.env } : {}),
    label: `check: ${label}`,
  });
}
