// A fake Minecraft server for the smoke-check tests (#104): the harness "copies" this file into
// the run dir as the server jar and launches it through a fake java (in tests, node itself), so
// it ignores JVM flags (-Xmx…, -jar <file>, nogui) and then behaves like a Paper-ish server:
// prints startup lines, reports ready with "Done (…)", and stops when it reads stop on stdin.
// Tests only — no test boots a real Paper/mod server.
// Flags (passed through the harness's server args): --never-ready, --ignore-stop, --early-exit,
// --forbid-line, --no-stop-line, --port-bind-fail, --spam, --secret, --spawn-child.
// Env: FAKE_MC_PID_FILE (write the pid there first). The fake-java launcher owns argv recording.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const rawArgs = process.argv.slice(2);
const flags = new Set();
for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i];
  if (arg === "-jar")
    i++; // skip the jar path
  else if (arg.startsWith("-X") || arg.startsWith("-D") || arg === "nogui") continue;
  else flags.add(arg);
}

if (process.env.FAKE_MC_PID_FILE) {
  writeFileSync(process.env.FAKE_MC_PID_FILE, String(process.pid));
}

const log = (line) => console.log(`[Server thread/INFO]: ${line}`);

if (flags.has("--spawn-child")) {
  const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 300000)"], {
    stdio: "ignore",
  });
  console.log(`GRANDCHILD_PID ${grandchild.pid}`);
}

console.log(`FAKE_MC_PID ${process.pid}`);
log("Starting fake Minecraft server");

if (flags.has("--early-exit")) {
  log("ERROR fake server cannot start: missing world (fake)");
  process.exit(1);
}
if (flags.has("--port-bind-fail")) {
  log("Starting Minecraft server on 127.0.0.1 (fake)");
  console.error("java.net.BindException: Address already in use: bind (fake)");
  process.exit(1);
}
if (flags.has("--spam")) {
  for (let i = 0; i < 3000; i++) log(`spam tick ${i} lorem ipsum dolor sit amet`);
}
if (flags.has("--secret")) {
  log("FakePlayer session token=supersecretvalue123 issued (fake)");
}

if (!flags.has("--never-ready")) {
  log('Preparing level "world" (fake)');
  log('Done (0.42s)! For help, type "help"');
  if (flags.has("--forbid-line")) {
    console.error("[Server thread/ERROR]: [FakePlugin] fake plugin failed to enable (fake)");
  }
} else {
  log("Still starting (fake)…");
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const cmd = line.trim();
  log(`[fake] got: ${cmd}`);
  if (cmd === "stop") {
    if (flags.has("--ignore-stop")) {
      log("[fake] ignoring stop (fake)");
      return;
    }
    if (flags.has("--no-stop-line")) {
      log("[fake] shutting down now (fake)");
      process.exit(0);
    }
    log("Stopping the server");
    log("Saving players");
    log("Saving worlds");
    process.exit(0);
  }
});
