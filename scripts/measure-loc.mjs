// LOC measurement: git ls-files + line counts. Excludes binaries.
// Usage: node scripts/measure-loc.mjs [--json out.json]
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const files = execSync("git ls-files", { encoding: "utf8" }).split(/\r?\n/).filter(Boolean);

function classify(p) {
  if (/(^|\/)node_modules\//.test(p)) return "excluded";
  if (/(^|\/)dist\//.test(p)) return "generated-dist";
  if (/^apps\/server\/drizzle\//.test(p)) return "generated-drizzle";
  if (/^apps\/web\/src\/components\/ui\//.test(p)) return "generated-shadcn";
  if (/\.(test|spec)\.[tj]sx?$/.test(p) || /(^|\/)(test|tests|__tests__|e2e)\//.test(p))
    return "test";
  if (/\.(snap)$/.test(p)) return "test";
  if (/\.(md|mdx|txt)$/.test(p)) return "docs";
  if (/\.(json|jsonc|yaml|yml|toml)$/.test(p)) return "config-data";
  if (/\.(css|scss|html)$/.test(p)) return "style-markup";
  if (/\.[tj]sx?$/.test(p) || /\.(mjs|cjs|mts|cts)$/.test(p)) return "source";
  if (/\.(sql)$/.test(p)) return "source-sql";
  return "other";
}
function pkgOf(p) {
  const m = p.match(/^(apps|packages)\/([^/]+)/);
  return m ? `${m[1]}/${m[2]}` : "(root)";
}
function extOf(p) {
  const m = p.match(/(\.[^/.]+)$/);
  return m ? m[1].toLowerCase() : "(none)";
}

const TEXT_EXT = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".json",
  ".jsonc",
  ".md",
  ".mdx",
  ".css",
  ".scss",
  ".html",
  ".sql",
  ".yaml",
  ".yml",
  ".toml",
  ".txt",
  ".snap",
  ".vue",
  ".svelte",
]);
let binaryCount = 0;
const perFile = [];
for (const f of files) {
  const ext = extOf(f);
  if (!TEXT_EXT.has(ext)) {
    binaryCount++;
    continue;
  }
  if (!existsSync(f)) continue;
  let content;
  try {
    content = readFileSync(f, "utf8");
  } catch {
    continue;
  }
  if (content.includes("\0")) {
    binaryCount++;
    continue;
  }
  const lines = content.length === 0 ? 0 : content.split(/\r\n|\n|\r/).length;
  // trailing newline creates phantom last empty; subtract 1 if ends with newline
  const adj = content.endsWith("\n") && lines > 0 ? lines - 1 : lines;
  perFile.push({ path: f, lines: adj, cls: classify(f), pkg: pkgOf(f), ext });
}

const agg = (keyFn) => {
  const m = new Map();
  for (const r of perFile) {
    const k = keyFn(r);
    const cur = m.get(k) ?? { files: 0, lines: 0 };
    cur.files++;
    cur.lines += r.lines;
    m.set(k, cur);
  }
  return [...m.entries()].map(([k, v]) => ({ k, ...v })).sort((a, b) => b.lines - a.lines);
};

const result = {
  totalTracked: files.length,
  binaryOrUncounted: binaryCount,
  totalTextLines: perFile.reduce((s, r) => s + r.lines, 0),
  totalTextFiles: perFile.length,
  byClass: agg((r) => r.cls),
  byPackage: agg((r) => r.pkg),
  byPkgClass: agg((r) => `${r.pkg} :: ${r.cls}`),
  byExt: agg((r) => r.ext),
  top25Source: perFile
    .filter((r) => r.cls === "source" || r.cls === "style-markup")
    .sort((a, b) => b.lines - a.lines)
    .slice(0, 25),
  top25All: [...perFile].sort((a, b) => b.lines - a.lines).slice(0, 25),
};

const asJson = process.argv.includes("--json");
const outIdx = process.argv.indexOf("--json");
if (asJson && process.argv[outIdx + 1]) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.argv[outIdx + 1], JSON.stringify(result, null, 2));
}
console.log(JSON.stringify(result, null, 2));
