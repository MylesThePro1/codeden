/**
 * Warn-only entry-size ratchet.
 *
 * Runs size-limit against the built entry chunk (`.size-limit.js`) and always
 * exits 0, so an over-budget entry warns without blocking anything. Tighten
 * the limits as the entry shrinks; never raise one to make a build pass. Once
 * the budget has held for a release or two, make it block by running
 * `size-limit` directly from the `size` script.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const bin = join(dirname(require.resolve("size-limit/package.json")), "bin.js");

const result = spawnSync(process.execPath, [bin], {
  cwd: join(import.meta.dirname, ".."),
  stdio: "inherit",
});

if (result.error) console.warn(`size ratchet could not run: ${result.error.message}`);
process.exitCode = 0;
