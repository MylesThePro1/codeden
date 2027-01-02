// The classifier guard: classify a verdict table with the base and the head classifier and
// fail when the head lets through something the base asked about (or refused a read-only
// session for). Run it with `pnpm guard:classifier [--base <ref>]`; the default base is
// `origin/main`, then `main`.
//
// The base source is copied out of git into `packages/providers/.classifier-base/` (ignored),
// so it resolves the same workspace dependencies as the head and never needs an install of its
// own. Each classifier runs in its own `tsx` process (`dump.ts`), so their modules never meet.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareVerdicts, describeVerdict } from "./compare.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BASE_COPY = join(ROOT, "packages", "providers", ".classifier-base");
const HEAD_SOURCE = join(ROOT, "packages", "providers", "src");
const DUMP = join(ROOT, "scripts", "classifier-guard", "dump.ts");
const ALLOWANCES = join(ROOT, "scripts", "classifier-guard", "allowances.json");
const MAX_BUFFER = 64 * 1024 * 1024;

const git = (args) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: MAX_BUFFER });

function parseArgs(argv) {
  let base;
  let keep = false;
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at];
    if (arg === "--base") base = argv[++at];
    else if (arg.startsWith("--base=")) base = arg.slice("--base=".length);
    else if (arg === "--keep") keep = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return { base, keep };
}

function resolveBase(requested) {
  for (const ref of requested ? [requested] : ["origin/main", "main"]) {
    try {
      git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      return ref;
    } catch {
      // Try the next one.
    }
  }
  throw new Error(
    requested
      ? `The base ref "${requested}" does not exist.`
      : "No base ref: neither origin/main nor main exists. Pass --base <ref>.",
  );
}

/** Copies `packages/providers/src` at `ref` into the ignored folder, and returns its src path. */
function materializeBase(ref) {
  rmSync(BASE_COPY, { recursive: true, force: true });
  mkdirSync(BASE_COPY, { recursive: true });
  // One archive and one extraction instead of a `git show` per file (a thousand processes is
  // minutes on a busy Windows machine).
  // A relative path: tar reads a Windows drive letter (`E:`) as a remote host otherwise.
  const archive = "packages/providers/.classifier-base/base.tar";
  execFileSync("git", ["archive", "--format=tar", "-o", archive, ref, "packages/providers/src"], {
    cwd: ROOT,
    maxBuffer: MAX_BUFFER,
  });
  execFileSync(
    "tar",
    ["-xf", archive, "-C", "packages/providers/.classifier-base"],
    { cwd: ROOT, maxBuffer: MAX_BUFFER },
  );
  rmSync(join(ROOT, archive), { force: true });
  const source = join(BASE_COPY, "packages", "providers", "src");
  if (!existsSync(join(source, "policy", "risk.ts"))) {
    throw new Error(`${ref} has no packages/providers/src/policy/risk.ts to compare against.`);
  }
  return source;
}

/** The tsx CLI to run the TypeScript dumper with, without a shell or a platform-specific bin. */
function tsxCli() {
  const store = join(ROOT, "node_modules", ".pnpm");
  if (existsSync(store)) {
    for (const entry of readdirSync(store)) {
      if (!entry.startsWith("tsx@")) continue;
      const cli = join(store, entry, "node_modules", "tsx", "dist", "cli.mjs");
      if (existsSync(cli)) return cli;
    }
  }
  throw new Error("tsx was not found: run pnpm install first.");
}

function classify(source) {
  const result = spawnSync(process.execPath, [tsxCli(), DUMP], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    env: { ...process.env, CLASSIFIER_SRC: source },
  });
  if (result.status !== 0) {
    throw new Error(`The classifier run failed for ${source}:\n${result.stderr || result.stdout}`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`The classifier run for ${source} printed no JSON:\n${result.stdout}`);
  }
}

function readAllowances() {
  if (!existsSync(ALLOWANCES)) return [];
  const text = readFileSync(ALLOWANCES, "utf8").trim();
  if (!text) return [];
  const entries = JSON.parse(text);
  if (!Array.isArray(entries)) throw new Error("allowances.json must hold an array.");
  return entries;
}

const { base: requestedBase, keep } = parseArgs(process.argv.slice(2));
const baseRef = resolveBase(requestedBase);
const baseCommit = git(["rev-parse", "--short", baseRef]).trim();
const headCommit = git(["rev-parse", "--short", "HEAD"]).trim();

console.log(`Classifier guard: ${baseRef} (${baseCommit}) -> HEAD (${headCommit})`);
const baseSource = materializeBase(baseRef);
const baseRows = classify(baseSource);
const headRows = classify(HEAD_SOURCE);
const result = compareVerdicts(baseRows, headRows, readAllowances());
if (!keep) rmSync(BASE_COPY, { recursive: true, force: true });

console.log(
  `  ${baseRows.length} cases: ${result.looser.length} looser, ${result.stricter.length} stricter, ${result.allowed.length} allowed`,
);
for (const one of result.allowed) {
  console.log(
    `  ~ ${one.id} (${one.input}): ${describeVerdict(one.base)} -> ${describeVerdict(one.head)}`,
  );
  console.log(`    allowed: ${one.reason}`);
}
for (const problem of result.problems) console.error(`  ! ${problem}`);
for (const entry of result.staleAllowances) {
  console.error(
    `  ! allowance ${entry.caseId ?? "(no case)"} ${JSON.stringify(entry.input ?? "")} is stale: ${entry.why}`,
  );
}
for (const one of result.unallowed) {
  console.error(
    `  x ${one.id} (${one.input}): ${describeVerdict(one.base)} -> ${describeVerdict(one.head)}`,
  );
}
if (result.unallowed.length > 0) {
  console.error(
    `${result.unallowed.length} verdict(s) loosened without an allowance. Fix the classifier, or add an entry to scripts/classifier-guard/allowances.json with the case id, its input and a reason.`,
  );
}
if (
  result.problems.length > 0 ||
  result.staleAllowances.length > 0 ||
  result.unallowed.length > 0
) {
  process.exitCode = 1;
}
