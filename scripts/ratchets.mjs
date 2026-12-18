#!/usr/bin/env node
/**
 * Runs the debt ratchets (knip for dead code, jscpd for duplication) in warn-only mode: the
 * summary always prints, and the process always exits 0, so CI can show the debt without
 * blocking a merge. The raw `pnpm deadcode` and `pnpm duplication` scripts keep the tools'
 * own exit codes for local use and for the threshold in jscpd.json.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const reportDir = mkdtempSync(join(tmpdir(), "codeden-ratchets-"));
const maxBuffer = 64 * 1024 * 1024;
// The installed packages' JS entry points, run with node: no shell, so arguments stay as they are.
const binaries = {
  knip: join(import.meta.dirname, "..", "node_modules", "knip", "bin", "knip.js"),
  jscpd: join(import.meta.dirname, "..", "node_modules", "jscpd", "run-jscpd.js"),
};

function run(name, args) {
  const result = spawnSync(process.execPath, [binaries[name], ...args], {
    encoding: "utf8",
    maxBuffer,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
}

/** The tools may print a banner before their JSON; take the first JSON object in the text. */
function parseJson(text) {
  const start = text.indexOf("{");
  if (start === -1) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

function count(list) {
  return Array.isArray(list) ? list.length : 0;
}

const KNIP_LABELS = {
  files: "unused files",
  dependencies: "unused dependencies",
  devDependencies: "unused devDependencies",
  unlisted: "unlisted dependencies",
  binaries: "unlisted binaries",
  unresolved: "unresolved imports",
  exports: "unused exports",
  types: "unused types",
  nsExports: "unused namespace exports",
  nsTypes: "unused namespace types",
  duplicates: "duplicate exports",
  enumMembers: "unused enum members",
  namespaceMembers: "unused namespace members",
  catalog: "unused catalog entries",
  catalogReferences: "unused catalog references",
  cycles: "dependency cycles",
};

function summarizeKnip() {
  const result = run("knip", ["--no-progress", "--reporter", "json"]);
  const report = parseJson(result.stdout);
  if (!report) {
    const detail = (result.stderr || result.stdout).trim().split("\n").at(-1) || "no output";
    return `knip: did not complete (exit ${result.status}): ${detail}`;
  }

  const totals = new Map();
  const perFile = new Map();
  for (const issue of report.issues ?? []) {
    let fileTotal = 0;
    for (const [key, label] of Object.entries(KNIP_LABELS)) {
      const n = count(issue[key]);
      if (n === 0) continue;
      totals.set(label, (totals.get(label) ?? 0) + n);
      if (key !== "dependencies" && key !== "devDependencies" && key !== "binaries") {
        fileTotal += n;
      }
    }
    if (issue.file && fileTotal > 0) perFile.set(issue.file, fileTotal);
  }

  const parts = [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, n]) => `${n} ${label}`);
  const lines = [`knip: ${parts.length > 0 ? parts.join(" · ") : "clean"}`];
  const worst = [...perFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (worst.length > 0) {
    lines.push(`  worst files: ${worst.map(([file, n]) => `${file} (${n})`).join(", ")}`);
  }
  if (result.status === 2) lines.push("  knip reported configuration errors (exit 2)");
  return lines.join("\n");
}

function summarizeJscpd() {
  const output = join(reportDir, "jscpd");
  const result = run("jscpd", [
    "--config",
    "jscpd.json",
    "--reporters",
    "json",
    "--output",
    output,
    "--silent",
  ]);

  let report = null;
  try {
    report = parseJson(readFileSync(join(output, "jscpd-report.json"), "utf8"));
  } catch {
    // No report: jscpd failed before writing one.
  }
  if (!report) {
    const detail = (result.stderr || result.stdout).trim().split("\n").at(-1) || "no output";
    return `jscpd: did not complete (exit ${result.status}): ${detail}`;
  }

  const total = report.statistics?.total ?? {};
  const percentage = Number(total.percentage ?? 0);
  const duplicated = Number(total.duplicatedLines ?? 0);
  const lines = Number(total.lines ?? 0);
  const clones = count(report.duplicates);
  return `jscpd: ${percentage.toFixed(2)}% duplicated (${duplicated} of ${lines} lines), ${clones} clones${
    result.status === 0 ? "" : " (over the threshold in jscpd.json)"
  }`;
}

// Warn-only means nothing here may fail the run, not even a tool that crashes or a missing binary.
function safely(summarize) {
  try {
    return summarize();
  } catch (error) {
    return `ratchet: did not complete: ${error instanceof Error ? error.message : String(error)}`;
  }
}

try {
  const summaries = [safely(summarizeKnip), safely(summarizeJscpd)];
  const footer =
    "Warn-only ratchets: findings never fail this run. Baselines live in the pull request.";
  console.log("");
  for (const summary of summaries) console.log(summary);
  console.log("");
  console.log(footer);

  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      const body = [
        "## Debt ratchets (warn only)",
        "",
        "```",
        ...summaries,
        "```",
        "",
        footer,
        "",
      ].join("\n");
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, body);
    } catch {
      // The summary is a convenience; the console output above is the source of truth.
    }
  }
} finally {
  try {
    rmSync(reportDir, { recursive: true, force: true });
  } catch {
    // A leftover temp directory is not worth failing a warn-only run over.
  }
}
