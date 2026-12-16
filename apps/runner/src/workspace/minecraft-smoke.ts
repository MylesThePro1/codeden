import { createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import {
  CHECK_OUTPUT_LIMIT,
  MINECRAFT_LOG_MAX_BYTES,
  type MinecraftSmokeConfig,
  minecraftJavaArgv,
  redactAndCount,
} from "@codeden/contracts";
import { childEnv } from "../process/env";
import type { ProcessSupervisor } from "../process/supervisor";
import { isAlive, killTreeAndOrphans, type ProcessLife, waitForExit } from "../process/tree";
import { isInside } from "../util/paths";

/** How long, after a kill, to wait for the server's exit before finishing anyway. */
const KILLED_GRACE_MS = 10_000;
/** How long the log stream may take to flush once the server is gone. */
const LOG_FLUSH_MS = 2_000;
/** Room kept at the end of the log file for its truncation note. */
const LOG_NOTE_RESERVE = 160;
/** Rolling redacted tail matched against ready/stop/expect/forbid texts. */
const SCAN_LIMIT = 65_536;
/** A server that failed to bind its port, as its log tail reports it. */
const BIND_FAILURE = /address already in use|failed to bind|bindexception|port .*in use/i;

export interface MinecraftSmokeOptions {
  supervisor: ProcessSupervisor;
  /** The session's folder: jar/plugins/mods come from here; the run dir is created under it. */
  cwd: string;
  config: MinecraftSmokeConfig;
  /** Kill the server after this long, overall. */
  timeoutMs: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
  /** Base folder for run dirs. Default `<cwd>/run` (gitignore it in the project). */
  runRoot?: string;
  /** Log file cap in bytes. Default `MINECRAFT_LOG_MAX_BYTES`. */
  maxLogBytes?: number;
}

export interface MinecraftSmokeResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  output: string;
  truncated: boolean;
}

/** A failure before (or without) launching, reported as a failed check with a named reason. */
function failed(started: number, output: string): MinecraftSmokeResult {
  return {
    exitCode: 1,
    timedOut: false,
    cancelled: false,
    durationMs: Date.now() - started,
    output,
    truncated: false,
  };
}

/** A named failure: what happened, under which preset, and the fix. */
function named(preset: string, what: string, fix: string): string {
  return `[codeden] minecraft smoke (${preset}): ${what} Fix: ${fix}\n`;
}

/** A free TCP port on loopback, for the run dir's server.properties. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  return port;
}

/**
 * Resolve a config-relative input (jar, plugin, mod) against the session folder, canonically:
 * it must exist and stay inside the folder's real path, so a symlink out of the tree is refused
 * before anything is copied or launched.
 */
async function resolveInside(
  rootReal: string,
  rel: string,
): Promise<{ path: string } | { error: string }> {
  const lexical = resolve(rootReal, rel);
  if (!isInside(rootReal, lexical)) return { error: "outside" };
  if (!existsSync(lexical)) return { error: "missing" };
  const real = await realpath(lexical);
  if (!isInside(rootReal, real)) return { error: "outside" };
  return { path: real };
}

/**
 * One Minecraft smoke check (§9 Project checks, #104): boot a dedicated Paper/mod server in an
 * isolated run dir and pass only on a clean, expected stop; refusals (no EULA acceptance, a
 * client config, a missing or escaping jar) happen before anything launches or is written.
 *
 * The run dir (`run/minecraft-smoke-*` under the session folder unless `runRoot` says otherwise)
 * gets a copy of the jar (and plugins/mods), an `eula.txt` only because the project config
 * carries the owner's `eula: true`, and offline loopback `server.properties` on an allocated or
 * configured port. The server runs there — never in the session tree — through the supervisor
 * (so stop, timeouts and runner shutdown own it), with a heap-capped argv and no shell. Its
 * redacted output streams to the bounded log file (confined to the run dir) and the result
 * tail; the check waits for the ready text, sends any console `commands` then the stop command
 * on stdin, and fails on a forbidden log line, a missing expected one, a missing stop line, or
 * a nonzero exit — killing the whole process tree (orphans included) on every path, so no Java
 * outlives the check.
 */
export async function runMinecraftSmoke(
  opts: MinecraftSmokeOptions,
): Promise<MinecraftSmokeResult> {
  const started = Date.now();
  const { config } = opts;
  const preset = config.preset;

  // The safety envelope first: nothing is created, copied or launched before these pass.
  if (config.eula !== true) {
    return failed(
      started,
      named(
        preset,
        `refusing to start: minecraft.eula is not true in .codeden/project.json. ` +
          `Accepting the Minecraft EULA is an owner decision recorded in version control. No server was started.`,
        `set "eula": true in the minecraft check in the project's .codeden/project.json (never edit eula.txt in a server folder as a substitute).`,
      ),
    );
  }
  if (preset === "client" || config.runClient === true) {
    return failed(
      started,
      named(
        preset,
        `refusing to launch a Minecraft client: a smoke check boots dedicated servers only, ` +
          `and a client has no console stdin to stop it through. No process was started.`,
        `use preset "paper" or "mod-server" with a dedicated-server jar, and remove runClient.`,
      ),
    );
  }

  const rootReal = await realpath(opts.cwd);
  const jar = await resolveInside(rootReal, config.jar);
  if ("error" in jar) {
    return failed(
      started,
      jar.error === "missing"
        ? named(
            preset,
            `server jar ${config.jar} not found in the session folder.`,
            `build or download it there, or fix minecraft.jar in .codeden/project.json.`,
          )
        : named(
            preset,
            `server jar ${config.jar} resolves outside the session folder (symlink escape refused).`,
            `copy the jar into the project, or point minecraft.jar at a file inside it.`,
          ),
    );
  }
  const inputs: { rel: string; from: string; to: string }[] = [];
  for (const [kind, list] of [
    ["plugins", config.plugins],
    ["mods", config.mods],
  ] as const) {
    for (const rel of list) {
      const resolved = await resolveInside(rootReal, rel);
      if ("error" in resolved) {
        return failed(
          started,
          named(
            preset,
            `${kind.slice(0, -1)} jar ${rel} ${resolved.error === "missing" ? "not found in the session folder" : "resolves outside the session folder (symlink escape refused)"}.`,
            `build or download it there, or fix minecraft.${kind} in .codeden/project.json.`,
          ),
        );
      }
      inputs.push({ rel, from: resolved.path, to: kind });
    }
  }

  const port = config.port && config.port > 0 ? config.port : await freePort();
  const runBase = opts.runRoot ?? join(opts.cwd, "run");
  await mkdir(runBase, { recursive: true });
  const runDir = await mkdtemp(join(runBase, "minecraft-smoke-"));
  const runDirReal = await realpath(runDir);

  // The log file is confined to the freshly created run dir: its parent is canonicalised
  // before anything is opened, so no config path can truncate a file in the session tree.
  const logParent = join(runDir, dirname(config.logFile));
  await mkdir(logParent, { recursive: true });
  const logParentReal = await realpath(logParent);
  if (!isInside(runDirReal, logParentReal)) {
    return failed(
      started,
      named(
        preset,
        `logFile ${config.logFile} resolves outside the run dir ${runDirReal} (refused before launch).`,
        `keep logFile inside the run dir, e.g. the default ${JSON.stringify(basename(config.logFile))} name.`,
      ),
    );
  }
  const logPath = join(logParentReal, basename(config.logFile));

  for (const input of inputs) {
    const dir = join(runDir, input.to);
    await mkdir(dir, { recursive: true });
    await copyFile(input.from, join(dir, basename(input.rel)));
  }
  const jarName = basename(config.jar);
  await copyFile(jar.path, join(runDir, jarName));
  await writeFile(
    join(runDir, "eula.txt"),
    "# Written by CodeDen's Minecraft smoke check because minecraft.eula is true in the project's .codeden/project.json.\neula=true\n",
  );
  await writeFile(
    join(runDir, "server.properties"),
    [
      `server-port=${port}`,
      "server-ip=127.0.0.1",
      "online-mode=false",
      "enforce-secure-profile=false",
      "motd=codeden-minecraft-smoke",
      "max-players=1",
      "view-distance=4",
      "simulation-distance=4",
      "spawn-protection=0",
      "",
    ].join("\n"),
  );

  const maxLogBytes = opts.maxLogBytes ?? MINECRAFT_LOG_MAX_BYTES;
  const logContentLimit = Math.max(0, maxLogBytes - LOG_NOTE_RESERVE);
  const log = createWriteStream(logPath, { flags: "w" });
  let logBytes = 0;
  let logError = false;
  let logNoted = false;
  log.on("error", () => {
    logError = true;
  });

  let output = "";
  let total = 0;
  let logTruncated = false;
  const appendTail = (text: string) => {
    total += text.length;
    output = (output + text).slice(-CHECK_OUTPUT_LIMIT);
  };
  const append = (text: string) => {
    appendTail(text);
    if (logError) return;
    if (logBytes >= logContentLimit) {
      if (!logNoted) {
        logNoted = true;
        logTruncated = true;
        const note = `[codeden] minecraft smoke (${preset}): log truncated at ${maxLogBytes} bytes\n`;
        log.write(note);
        logBytes += note.length;
        appendTail(note);
      }
      return;
    }
    const room = logContentLimit - logBytes;
    const piece = text.length <= room ? text : text.slice(0, room);
    log.write(piece);
    logBytes += piece.length;
  };

  const javaArgv = minecraftJavaArgv(config);
  const argv = [
    ...javaArgv,
    `-Xms${Math.min(config.heapMb, 512)}M`,
    `-Xmx${config.heapMb}M`,
    "-jar",
    jarName,
    ...config.args,
    "nogui",
  ];
  const life: ProcessLife = { startedAt: Date.now() };
  const child = opts.supervisor.spawn(argv[0] as string, argv.slice(1), {
    cwd: runDir,
    env: { ...childEnv(), ...opts.env },
    stdio: ["pipe", "pipe", "pipe"],
    label: `minecraft smoke (${preset}): ${argv.join(" ")}`,
  });

  let scan = "";
  let ready = false;
  let stopSent = false;
  let stopLineSeen = false;
  let forbiddenHit: string | null = null;
  const expectSeen = new Set<string>();
  let spawnFailed = false;
  let timedOut = false;
  let cancelled = false;
  let stopTimedOut = false;
  let exitCode: number | null = null;
  let killing = false;

  let finish!: () => void;
  const done = new Promise<void>((resolveDone) => {
    finish = resolveDone;
  });
  let finished = false;
  const settle = () => {
    if (finished) return;
    finished = true;
    finish();
  };

  const timers: NodeJS.Timeout[] = [];
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(run, ms);
    timers.push(timer);
    return timer;
  };

  /** End the server's whole tree (itself, what it started, orphans too); never rejects. */
  const killTree = async () => {
    if (killing || child.pid === undefined) return;
    killing = true;
    await killTreeAndOrphans(child.pid, { ...life }).catch(() => undefined);
    // Not seen exiting yet: give the exit a bounded grace, then finish anyway, so the
    // session's check slot frees even if the exit is never seen.
    void waitForExit(child.pid, KILLED_GRACE_MS).then(() => settle());
  };

  const sendStop = () => {
    if (stopSent) return;
    stopSent = true;
    for (const command of config.commands) {
      append(`[codeden] minecraft smoke (${preset}): sending command "${command}"\n`);
      child.stdin?.write(`${command}\n`);
    }
    append(
      `[codeden] minecraft smoke (${preset}): saw "${config.readyText}"; sending "${config.stopCommand}"\n`,
    );
    child.stdin?.write(`${config.stopCommand}\n`);
    later(config.stopTimeoutSec * 1000, () => {
      stopTimedOut = true;
      append(
        `[codeden] minecraft smoke (${preset}): server did not exit within ${config.stopTimeoutSec}s of "${config.stopCommand}"; killing it\n`,
      );
      void killTree();
    });
  };

  append(
    `[codeden] minecraft smoke (${preset}): starting "${argv.join(" ")}" in ${runDir}\n` +
      `[codeden] minecraft smoke (${preset}): run dir ${runDir}\n` +
      `[codeden] minecraft smoke (${preset}): log ${logPath}\n`,
  );
  child.stdin?.on("error", () => undefined);

  const onData = (chunk: Buffer) => {
    // Everything downstream (log file, result tail, matching) sees the redacted stream.
    const text = redactAndCount(chunk.toString("utf8")).text;
    append(text);
    scan = (scan + text).slice(-SCAN_LIMIT);
    if (stopSent && scan.includes(config.stopText)) stopLineSeen = true;
    for (const line of config.expectLog) {
      if (!expectSeen.has(line) && scan.includes(line)) expectSeen.add(line);
    }
    if (forbiddenHit === null) {
      const hit = config.forbidLog.find((line) => scan.includes(line)) ?? null;
      if (hit !== null) {
        forbiddenHit = hit;
        append(
          named(
            preset,
            `forbidden log line seen: "${hit}".`,
            `the server logged a line listed in minecraft.forbidLog; fix the cause above (often a plugin or mod failing to enable).`,
          ),
        );
        if (ready) sendStop();
        else void killTree();
        return;
      }
    }
    if (ready) return;
    // Keep a rolling tail long enough for the ready text split across chunks.
    if (!scan.includes(config.readyText)) return;
    ready = true;
    sendStop();
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);

  later(opts.timeoutMs, () => {
    timedOut = true;
    append(
      `[codeden] minecraft smoke (${preset}): timed out after ${opts.timeoutMs} ms; killing the server\n`,
    );
    void killTree();
  });
  const onAbort = () => {
    cancelled = true;
    append(`[codeden] minecraft smoke (${preset}): cancelled; killing the server\n`);
    void killTree();
  };
  if (opts.signal?.aborted) onAbort();
  else opts.signal?.addEventListener("abort", onAbort, { once: true });

  child.once("error", (error) => {
    spawnFailed = true;
    const code = (error as NodeJS.ErrnoException).code;
    append(
      code === "ENOENT"
        ? named(
            preset,
            `java executable "${javaArgv.join(" ")}" not found.`,
            `install a JDK/JRE (21+) and put java on PATH, or set minecraft.java in .codeden/project.json.`,
          )
        : `[codeden] minecraft smoke (${preset}): could not start the server: ${error.message}\n`,
    );
    settle();
  });
  child.once("exit", (code) => {
    life.endedAt = Date.now();
    exitCode = code;
    settle();
  });
  child.once("close", (code) => {
    life.endedAt ??= Date.now();
    exitCode ??= code;
    settle();
  });

  await done;
  opts.signal?.removeEventListener("abort", onAbort);
  for (const timer of timers) clearTimeout(timer);

  // Whatever the server left running goes with it, awaited: a smoke check that passed by
  // leaving Java behind would be worse than none. A kill path already swept its tree, so it
  // sweeps again only when the server itself is somehow still alive.
  if (child.pid !== undefined && !(killing && !isAlive(child.pid))) {
    await killTreeAndOrphans(child.pid, { ...life }).catch(() => undefined);
    if (isAlive(child.pid)) {
      append(`[codeden] minecraft smoke (${preset}): WARNING the server process is still alive\n`);
    }
  }

  const verdict = (code: number | null, note: string): MinecraftSmokeResult => {
    append(note);
    return {
      exitCode: code,
      timedOut,
      cancelled,
      durationMs: Date.now() - started,
      output,
      truncated: total > output.length || logTruncated,
    };
  };
  const missingExpect = config.expectLog.filter((line) => !expectSeen.has(line));
  let result: MinecraftSmokeResult;
  if (cancelled) result = verdict(null, "");
  else if (timedOut) result = verdict(null, "");
  else if (spawnFailed) result = verdict(1, "");
  else if (logError) {
    result = verdict(
      1,
      named(
        preset,
        `writing the log file ${logPath} failed.`,
        `check the run dir is writable; the server may have run, but its log could not be filed as evidence.`,
      ),
    );
  } else if (forbiddenHit !== null) result = verdict(1, "");
  else if (stopTimedOut) result = verdict(1, "");
  else if (!ready) {
    result = BIND_FAILURE.test(output)
      ? verdict(
          1,
          named(
            preset,
            `server could not bind port ${port} on 127.0.0.1 (it is already in use).`,
            `stop the other server using it, or set minecraft.port to a free port in .codeden/project.json.`,
          ),
        )
      : verdict(
          1,
          `[codeden] minecraft smoke (${preset}): server exited (code ${exitCode ?? "?"}) before reporting "${config.readyText}"\n`,
        );
  } else if (!stopLineSeen) {
    result = verdict(
      1,
      named(
        preset,
        `server exited (code ${exitCode ?? "?"}) after "${config.stopCommand}" without its clean-stop line "${config.stopText}".`,
        `read the log tail above: the stop was not completed cleanly (check minecraft.stopText if this server's wording differs).`,
      ),
    );
  } else if (missingExpect.length > 0) {
    result = verdict(
      1,
      named(
        preset,
        `expected log line(s) never appeared: ${missingExpect.map((line) => JSON.stringify(line)).join(", ")}.`,
        `the server stopped cleanly but never logged them; check the plugin/mod named in minecraft.expectLog actually enabled.`,
      ),
    );
  } else if (exitCode !== 0) {
    result = verdict(
      1,
      `[codeden] minecraft smoke (${preset}): server exited with code ${exitCode ?? "?"} after "${config.stopCommand}"\n`,
    );
  } else {
    result = verdict(
      0,
      `[codeden] minecraft smoke (${preset}): server ready and stopped cleanly; log filed at ${logPath}\n`,
    );
  }

  log.end();
  let flushTimer: NodeJS.Timeout | undefined;
  await Promise.race([
    new Promise<void>((resolveFlush) => {
      log.once("finish", resolveFlush);
      log.once("error", () => resolveFlush());
    }),
    new Promise<void>((resolveFlush) => {
      flushTimer = setTimeout(resolveFlush, LOG_FLUSH_MS);
    }),
  ]);
  if (flushTimer) clearTimeout(flushTimer);
  // A log write that failed late (during flush) must not leave a pass standing.
  if (logError && result.exitCode === 0) {
    result = {
      ...result,
      exitCode: 1,
      output: (
        result.output +
        named(
          preset,
          `writing the log file ${logPath} failed.`,
          `check the run dir is writable; the server may have run, but its log could not be filed as evidence.`,
        )
      ).slice(-CHECK_OUTPUT_LIMIT),
    };
  }
  return result;
}
