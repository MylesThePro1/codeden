// Cold server startup on a TEMP fixture home (Phase 1 measurement; never the real home).
// Usage: node --import tsx scripts/perf-startup.ts
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { startServer } from "../apps/server/src/server";

for (let run = 0; run < 3; run++) {
  const home = mkdtempSync(join(os.tmpdir(), "codeden-perf-startup-"));
  const t0 = performance.now();
  const server = await startServer({ port: 0, dataDir: home, token: "bench-token", runner: false });
  const tReady = performance.now();
  const res = await fetch(`http://127.0.0.1:${server.port}/sessions`, {
    headers: { authorization: "Bearer bench-token" },
  }).catch((e) => e);
  const tFirst = performance.now();
  console.log(
    `run ${run}: startServer ready ${Math.round(tReady - t0)} ms, first GET /sessions ${res instanceof Error ? `ERR ${res.message}` : `status ${res.status}`} in ${Math.round(tFirst - tReady)} ms`,
  );
  await server.close();
  rmSync(home, { recursive: true, force: true });
}
