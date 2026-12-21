// Probe for the missing Windows setup advice in `codeden doctor` (issue #171):
// run doctor on a throwaway home and look for the Dev Drive / search-indexing advice.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "codeden-doctor-probe-"));
try {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "apps/cli/src/main.ts", "doctor", "--home", home],
    { encoding: "utf8", timeout: 180_000 },
  );
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const wanted = ["Dev Drive", "Search indexing"];
  const missing = wanted.filter((line) => !output.includes(line));
  console.log(output);
  if (missing.length > 0) {
    console.error(`\nFAIL: doctor gave no Windows setup advice (missing: ${missing.join(", ")})`);
    process.exitCode = 1;
  } else {
    console.log("\nPASS: doctor suggests the Windows setup changes");
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
