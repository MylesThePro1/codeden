import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StorageMeter } from "../src/services/sessions/storage-meter";

const WORKSPACES = Number(process.argv[2] ?? 150);
const home = mkdtempSync(join(tmpdir(), "storage-bench-"));
for (let w = 0; w < WORKSPACES; w++) {
  const root = join(home, "wt", `p${w % 3}`, `w${w}`);
  for (let d = 0; d < 5; d++) {
    const dir = join(root, "node_modules", `pkg${d}`, "src");
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < 20; f++) writeFileSync(join(dir, `f${f}.js`), "x".repeat(1000));
  }
}
const time = async (label: string, meter: StorageMeter) => {
  const t = performance.now();
  const total = await meter.refresh();
  console.log(`${label}: ${(performance.now() - t).toFixed(0)} ms, ${(total / 1024 / 1024).toFixed(1)} MB`);
};
const meter = new StorageMeter(home);
await time("cold (new home)", meter);
await time("warm (same instance)", meter);
await time("warm start (new instance)", new StorageMeter(home));
rmSync(home, { recursive: true, force: true });
