// A fake Minecraft server for the smoke-check tests (#104): prints Paper-like startup lines,
// reports ready with "Done (…)", and stops when it reads the stop command on stdin. Tests only —
// no test boots a real Paper/mod server. Flags: --never-ready, --ignore-stop, --early-exit.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const flags = new Set(process.argv.slice(2));
if (process.env.FAKE_MC_PID_FILE) {
  writeFileSync(process.env.FAKE_MC_PID_FILE, String(process.pid));
}
const log = (line) => console.log(`[Server thread/INFO]: ${line}`);

console.log(`FAKE_MC_PID ${process.pid}`);
log("Starting fake Minecraft server");

if (flags.has("--early-exit")) {
  log("ERROR fake server cannot start: missing world (fake)");
  process.exit(1);
}

if (!flags.has("--never-ready")) {
  log('Preparing level "world" (fake)');
  log('Done (0.42s)! For help, type "help"');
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
    log("Stopping the server");
    log("Saving players");
    log("Saving worlds");
    process.exit(0);
  }
});
