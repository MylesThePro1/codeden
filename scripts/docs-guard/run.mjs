// The docs guard: every repository file a doc or comment mentions must still exist, and no
// text may describe a behaviour on REMOVED (removed.mjs). Tracked files only, read as text:
// no network, no git beyond `git ls-files`.
//
//   pnpm guard:docs          fails on any hit (what CI runs; CodeHarden's guard failed too)
//   pnpm guard:docs --warn   prints the same report but exits 0

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkEntries, commentLines, describeFailure } from "./check.mjs";
import { ALLOWED, REMOVED } from "./removed.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SELF = "scripts/docs-guard/";
const SOURCE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|sh|ps1)$/;
const warn = process.argv.includes("--warn");

const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
  .split(/\r?\n/)
  .filter(Boolean);

const entries = [];
for (const file of tracked) {
  // The guard's own data spells the removed phrases and the allow patterns, and CHANGELOG.md
  // is history: a past release may describe what was removed then.
  if (file.startsWith(SELF) || file === "CHANGELOG.md") continue;
  const isDoc = file.endsWith(".md");
  if (!isDoc && !SOURCE.test(file)) continue;
  const text = readFileSync(join(ROOT, file), "utf8");
  if (isDoc) {
    const lines = text.split(/\r?\n/).map((line, at) => ({ number: at + 1, text: line }));
    entries.push({ file, lines });
  } else if (SOURCE.test(file)) {
    entries.push({ file, lines: commentLines(file, text) });
  }
}

// A reference is checked when it is rooted in the repository (a known top-level folder) or
// when it resolves beside the file that mentions it. A bare module fragment (`policy/risk.ts`,
// `src/index.ts`) is ambiguous: it may be shorthand inside a package, a build output or an
// example, so it is left alone rather than guessed at.
const ROOTED = /^(?:apps|packages|docs|scripts|changes|\.github)\//;
const GENERATED = /(?:^|\/)(?:dist|node_modules)\//;
const exists = (reference, file) => {
  if (GENERATED.test(reference)) return true;
  if (
    [join(ROOT, reference), join(ROOT, dirname(file), reference)].some((candidate) =>
      existsSync(candidate),
    )
  ) {
    return true;
  }
  // A fragment may name a file in another package (`scripts/version.mjs` from apps/desktop).
  if (tracked.some((one) => one === reference || one.endsWith(`/${reference}`))) return true;
  return !ROOTED.test(reference);
};

const { failures, staleAllows } = checkEntries(entries, {
  exists,
  removed: REMOVED,
  allowed: ALLOWED,
});

for (const failure of failures) console.error(describeFailure(failure));
for (const entry of staleAllows) {
  console.error(
    `allow entry for ${entry.file} ${entry.reference ?? entry.pattern ?? ""} is stale: it excuses nothing (${entry.reason})`,
  );
}
const scanned = entries.reduce((sum, one) => sum + one.lines.length, 0);
console.log(
  `Docs guard: ${entries.length} files, ${scanned} lines scanned, ${failures.length} hit(s), ${staleAllows.length} stale allow(s)`,
);
if (!warn && (failures.length > 0 || staleAllows.length > 0)) process.exitCode = 1;
