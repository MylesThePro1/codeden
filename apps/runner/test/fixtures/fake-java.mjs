// A fake `java` launcher for the smoke-check tests (#104 review): the harness launches it with
// JVM args (`-Xms… -Xmx… -jar <jar> <server args> nogui`) exactly as it would a real java; it
// records that argv (FAKE_MC_ARGV_FILE, the no-spawn proof) and runs the jar it was handed —
// the fake server fixture — with the server args, inheriting stdio so the harness sees one
// stream. Tests only.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
if (process.env.FAKE_MC_ARGV_FILE) {
  writeFileSync(process.env.FAKE_MC_ARGV_FILE, JSON.stringify({ argv, pid: process.pid }));
}

const jarAt = argv.indexOf("-jar");
const jar = jarAt >= 0 ? argv[jarAt + 1] : undefined;
if (!jar) {
  console.error("fake java: no -jar argument");
  process.exit(2);
}
const serverArgs = argv.slice(jarAt + 2);
// Node will not load a ".jar" path as JS, so materialise the jar's content as a module first.
const script = join(process.cwd(), ".fake-server.mjs");
writeFileSync(script, readFileSync(jar));
const child = spawn(process.execPath, [script, ...serverArgs], { stdio: "inherit" });
child.on("error", (error) => {
  console.error(`fake java: could not run jar: ${error.message}`);
  process.exit(2);
});
child.on("exit", (code) => process.exit(code ?? 1));
