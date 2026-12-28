/**
 * Runner process entry. Started detached by the server:
 *   node main.js --home <dir> [--fake] [--no-builtin] [--replay <fixture.json>] [--mcp-upstream <url>]
 *     [--opencode <path to the opencode executable>] [--backend <local|docker|upstash-box|ssh>]
 */
import { parseArgs } from "node:util";
import { RunnerBackendId } from "@codeden/contracts";
import { refreshProcessPath } from "@codeden/providers";
import { startRunner } from "./runner";
import { applyRunnerPriority } from "./util/priority";

const { values } = parseArgs({
  options: {
    home: { type: "string" },
    fake: { type: "boolean", default: false },
    /** Also load the second scripted provider (`fake-alt`; cross-provider tests #88). */
    "fake-alt": { type: "boolean", default: false },
    /** Skip the real Claude Code / Codex adapters (tests that only use Fake or Replay). */
    "no-builtin": { type: "boolean", default: false },
    /** Serve a recorded fixture as the `replay` provider (repeatable). */
    replay: { type: "string", multiple: true },
    "mcp-upstream": { type: "string" },
    /** Run OpenCode from this executable (an install outside PATH, or the fake in tests). */
    opencode: { type: "string" },
    /** Where this runner runs (a sandbox backend starts it with its own id). Default `local`. */
    backend: { type: "string" },
  },
  allowPositionals: false,
});

const home = values.home ?? process.env.CODEDEN_HOME;
if (!home) {
  console.error("codeden runner: --home or CODEDEN_HOME is required");
  process.exit(2);
}
const backend = RunnerBackendId.safeParse(values.backend ?? "local");
if (!backend.success) {
  console.error(`codeden runner: unknown --backend "${values.backend}"`);
  process.exit(2);
}

const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);

// A service or shortcut can start the runner without the user's PATH: pick the registry's up
// once, before any terminal, check or agent starts with it (§14).
const priority = applyRunnerPriority();
if (priority) log(priority);

const pickedUp = await refreshProcessPath();
if (pickedUp.length > 0) log(`PATH: picked up ${pickedUp.join(", ")}`);

try {
  const runner = await startRunner({
    home,
    backend: backend.data,
    enableFakeProvider: values.fake,
    enableFakeAltProvider: values["fake-alt"],
    builtinProviders: !values["no-builtin"],
    replayFixtures: values.replay,
    openCodeExecutable: values.opencode,
    mcpUpstreamUrl: values["mcp-upstream"],
    sweepDescendants: true,
    log,
    onShutdown: (exitCode) => process.exit(exitCode),
  });
  let stopping = false;
  // A test runner is detached like a real one, so a test worker that is killed (a timeout, a
  // crash) would leave it listening forever. Only `--fake` runners watch their launcher; a real
  // runner outlives the server by design (§4.2).
  const parentPid = Number(process.env.CODEDEN_PARENT_PID);
  if (values.fake && Number.isInteger(parentPid) && parentPid > 0) {
    setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        if (stopping) return;
        stopping = true;
        log(`runner: launcher ${parentPid} is gone; a test runner exits with it`);
        setTimeout(() => process.exit(1), 10_000).unref();
        void runner.close().finally(() => process.exit(0));
      }
    }, 5_000).unref();
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      log(`runner: received ${signal}`);
      // Backstop (#588): exit even if shutdown hangs.
      setTimeout(() => process.exit(1), 60_000).unref();
      void runner.close().then(
        () => process.exit(0),
        (error: unknown) => {
          log(`runner shutdown failed: ${String(error)}`);
          process.exit(1);
        },
      );
    });
  }
} catch (error) {
  log(`failed to start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
