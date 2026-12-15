// CPU-profile driver for the storage scan hot path (Phase 1 measurement).
// Builds the same fixture as apps/server/scripts/perf-bench.ts (150 workspaces x 40 files)
// in a temp home, then runs StorageMeter.refresh() repeatedly.
// Usage: node --cpu-prof --cpu-prof-dir <dir> --import tsx scripts/perf-storage-prof.ts
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { StorageMeter } from "../apps/server/src/services/sessions/storage-meter";

const fixture = join(os.tmpdir(), "codeden-prof-storage-fixture");
const mode = process.argv[2] ?? "build";
if (mode === "build") {
  rmSync(fixture, { recursive: true, force: true });
  for (let w = 0; w < 150; w++) {
    for (let d = 0; d < 4; d++) {
      const dir = join(fixture, "wt", "project", `ws-${w}`, "src", `mod-${d}`);
      mkdirSync(dir, { recursive: true });
      for (let f = 0; f < 10; f++) writeFileSync(join(dir, `file-${f}.ts`), "x".repeat(1024));
    }
  }
  console.log(`built ${fixture}`);
} else {
  for (let i = 0; i < 60; i++) {
    const t0 = performance.now();
    const bytes = await new StorageMeter(fixture).refresh();
    console.log(`refresh ${i}: ${bytes} bytes in ${Math.round(performance.now() - t0)} ms`);
  }
}
