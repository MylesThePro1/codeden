// Summarize a `node --cpu-prof` profile as top self-time functions.
// Usage: node scripts/summarize-cpuprofile.mjs <file.cpuprofile> [--top 15]
// Self time of a leaf node = samples landing on it x the sampling interval between
// consecutive samples (from timeDeltas). Functions are aggregated by name + file basename
// so inlined/multiple node ids for one source function report together. (native)/[unknown]
// buckets are kept apart so syscall/libuv time is never silently attributed to app code.
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const topAt = args.indexOf("--top");
const TOP = topAt === -1 ? 15 : Number(args[topAt + 1] ?? 15);
if (!file) {
  console.error("usage: node scripts/summarize-cpuprofile.mjs <file.cpuprofile> [--top N]");
  process.exit(2);
}

const profile = JSON.parse(readFileSync(file, "utf8"));
const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
const samples = profile.samples ?? [];
const deltas = profile.timeDeltas ?? [];
const totalUs = deltas.reduce((a, b) => a + b, 0);

const self = new Map();
for (let i = 0; i < samples.length; i++) {
  const node = nodes.get(samples[i]);
  if (!node) continue;
  const cf = node.callFrame;
  const url = cf.url ? basename(cf.url.split("?")[0]) : "(native)";
  const where = cf.url ? `${url}:${cf.lineNumber + 1}` : "(native)";
  const label = `${cf.functionName || "(anonymous)"} — ${where}`;
  // App code = this repo's sources; node internals, tsx loader plumbing and node_modules
  // are reported in the raw top list but kept out of the app list.
  const full = (cf.url ?? "").replaceAll("\\", "/");
  const isApp =
    /(^|\/)(apps|packages|scripts)\//.test(full) &&
    !full.includes("/node_modules/") &&
    !full.includes("/test/");
  const us = deltas[i] ?? 0;
  const prev = self.get(label) ?? { us: 0, samples: 0, app: isApp };
  prev.us += us;
  prev.samples += 1;
  self.set(label, prev);
}

const ranked = [...self.entries()]
  .map(([label, v]) => ({ label, ms: v.us / 1000, samples: v.samples, app: v.app }))
  .sort((a, b) => b.ms - a.ms);

console.log(
  `${file}: ${samples.length} samples, ${Math.round(totalUs / 1000)} ms sampled (${(totalUs / 1e6).toFixed(2)} s wall in profile)`,
);
console.log("top self-time functions (aggregated by name + file:line):");
for (const r of ranked.slice(0, TOP)) {
  const pct = totalUs ? ((r.ms * 1000) / totalUs) * 100 : 0;
  console.log(
    `  ${pct.toFixed(1).padStart(5)}%  ${r.ms.toFixed(1).padStart(9)} ms  ${String(r.samples).padStart(6)} samples  ${r.label}`,
  );
}
const named = (l) =>
  !l.startsWith("(anonymous)") && !l.startsWith("(idle)") && !l.startsWith("(garbage");
const appNamed = ranked.filter((r) => r.app && named(r.label.split(" — ")[0]));
console.log("top app functions (ranked list minus native/anonymous/idle):");
for (const r of appNamed.slice(0, TOP)) {
  const pct = totalUs ? ((r.ms * 1000) / totalUs) * 100 : 0;
  console.log(
    `  ${pct.toFixed(1).padStart(5)}%  ${r.ms.toFixed(1).padStart(9)} ms  ${String(r.samples).padStart(6)} samples  ${r.label}`,
  );
}
