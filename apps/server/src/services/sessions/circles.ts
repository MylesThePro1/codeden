/**
 * The circles detector: pure logic behind the circles guard (`circles-guard.ts`). It watches
 * one turn's tool-call outcomes and says when the session has gone in circles — the same
 * command rerun and failing without a passing attempt in between, or one file edited over and
 * over without settling. A project may tune the thresholds in `.codeden/project.json`
 * (`circles`); the defaults are constants on purpose: they ride every agent turn, and a
 * mis-tuned guard that fires on honest work costs more than the loops it saves.
 */

import { CIRCLES_DEFAULTS, matchesGlob } from "@codeden/contracts";

export const CIRCLE_FAILURES = CIRCLES_DEFAULTS.failures;

export const CHURN_EDITS = CIRCLES_DEFAULTS.churnEdits;

export interface CircleThresholds {
  failures: number;
  churnEdits: number;
}

export const MAX_CONSECUTIVE_NUDGES = 3;

export function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

export interface CircleVerdict {
  kind: "circle";
  command: string;
  failures: number;
}

export interface ChurnVerdict {
  kind: "churn";
  path: string;
  edits: number;
}

export interface DriftVerdict {
  kind: "drift";
  /** The expected path patterns (globs) the work should stay inside. */
  expected: string[];
  /** The edited paths that matched none of the expected patterns. */
  edited: string[];
}

export type Verdict = CircleVerdict | ChurnVerdict | DriftVerdict;

const URL = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const PATH = /[\w.*?@-]+(?:\/[\w.*?@-]+)*\/?/g;
const FILE_NAME = /^[\w@-][\w.@-]*\.[a-z][a-z0-9]{0,7}$/i;
const VERSION = /^v?\d+(\.\d+){1,2}$/i;

/** Glob-aware named-path extraction for text. */
export function namedPaths(text: string): string[] {
  return extractPaths(text);
}

export function extractPaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.replace(URL, " ").matchAll(PATH)) {
    const path = match[0]
      .replace(/^(\.{1,2}\/)+/, "")
      .replace(/\.+$/, "")
      .replace(/\/+$/, "");
    if (!path) continue;
    if (VERSION.test(path)) continue;
    const isGlob = path.includes("*") || path.includes("?");
    const segments = path.split("/").filter(Boolean).length;
    if (!(segments >= 2 || FILE_NAME.test(path) || isGlob)) continue;
    found.add(path);
  }
  return [...found];
}

/** Normalize an edited path to a forward-slash path relative to the session worktree. */
export function normalizeEditedPath(
  path: string,
  roots: Array<string | null | undefined> = [],
): string {
  let p = path.replace(/\\/g, "/");
  for (const root of roots) {
    if (!root) continue;
    const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!r) continue;
    if (p === r) {
      p = "";
      break;
    }
    if (p.startsWith(`${r}/`)) {
      p = p.slice(r.length + 1);
      break;
    }
  }
  return p;
}

export class TurnTracker {
  private readonly streaks = new Map<string, number>();
  private readonly edits = new Map<string, number>();
  private readonly fired = new Map<string, Verdict>();
  /** Expected path patterns (globs) for drift detection. */
  public expected: string[] = [];

  constructor(
    private readonly thresholds: CircleThresholds = {
      failures: CIRCLE_FAILURES,
      churnEdits: CHURN_EDITS,
    },
  ) {}

  circle(command: string): CircleVerdict | undefined {
    const key = normalizeCommand(command);
    const streak = (this.streaks.get(key) ?? 0) + 1;
    this.streaks.set(key, streak);
    const fired = `circle:${key}`;
    if (streak < this.thresholds.failures || this.fired.has(fired)) return undefined;
    const verdict: CircleVerdict = { kind: "circle", command: key, failures: streak };
    this.fired.set(fired, verdict);
    return verdict;
  }

  passed(command: string): void {
    this.streaks.set(normalizeCommand(command), 0);
  }

  edited(path: string): ChurnVerdict | undefined {
    const count = (this.edits.get(path) ?? 0) + 1;
    this.edits.set(path, count);
    const fired = `churn:${path}`;
    if (count < this.thresholds.churnEdits || this.fired.has(fired)) return undefined;
    const verdict: ChurnVerdict = { kind: "churn", path, edits: count };
    this.fired.set(fired, verdict);
    return verdict;
  }

  /** Evaluate scope drift at turn end. */
  drift(): DriftVerdict | undefined {
    if (this.expected.length === 0) return undefined;
    const edited = [...this.edits.keys()];
    if (edited.length === 0) return undefined;
    const anyMatch = edited.some((ep) => this.expected.some((pat) => matchesGlob(ep, pat)));
    if (anyMatch) return undefined;
    const key = "drift";
    if (this.fired.has(key)) return undefined;
    const verdict: DriftVerdict = {
      kind: "drift",
      expected: [...this.expected],
      edited,
    };
    this.fired.set(key, verdict);
    return verdict;
  }

  verdicts(): Verdict[] {
    return [...this.fired.values()];
  }

  get firedAnything(): boolean {
    return this.fired.size > 0;
  }
}

export function circlesMessage(verdicts: Verdict[]): string | null {
  if (verdicts.length === 0) return null;
  const lines: string[] = [];
  for (const v of verdicts) {
    if (v.kind === "circle") {
      lines.push(`\`${v.command}\` failed ${v.failures} times in a row without a passing run.`);
    } else if (v.kind === "churn") {
      lines.push(`\`${v.path}\` was edited ${v.edits} times in this turn without settling.`);
    } else {
      lines.push(
        `Scope drift: edited ${v.edited.map((p) => `\`${p}\``).join(", ")} but expected ${v.expected.map((p) => `\`${p}\``).join(", ")}.`,
      );
    }
  }
  return lines.join(" ");
}

export function redirectMessage(verdicts: Verdict[]): string {
  return redirectBody(verdicts, "CodeDen stopped this turn: you were going in circles.");
}

export function steerMessage(verdicts: Verdict[]): string {
  return redirectBody(verdicts, "CodeDen stepped into this turn: you were going in circles.");
}

function redirectBody(verdicts: Verdict[], lead: string): string {
  const parts: string[] = [lead];
  for (const v of verdicts) {
    parts.push(
      v.kind === "circle"
        ? `- \`${v.command}\` failed ${v.failures} times in a row without a passing run.`
        : v.kind === "churn"
          ? `- \`${v.path}\` was edited ${v.edits} times in this turn without settling.`
          : `- Scope drift: edited ${v.edited.map((p) => `\`${p}\``).join(", ")} but expected ${v.expected.map((p) => `\`${p}\``).join(", ")}.`,
    );
  }
  // drift-specific guidance
  if (verdicts.some((v) => v.kind === "drift")) {
    parts.push("Stay inside the named paths, or explain the scope change before editing further.");
  }
  parts.push(
    "Don't rerun the same thing and hope for a different result. Instead:",
    "- Read the full error output and name the actual cause before changing anything.",
    "- Change one thing at a time, and say what you changed and why.",
    "- If the blocker is outside your reach (a missing dependency, permissions, the environment), stop and report it or ask for what you need instead of retrying.",
  );
  return parts.join("\n");
}
