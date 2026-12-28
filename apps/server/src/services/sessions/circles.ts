/**
 * The circles detector: pure logic behind the circles guard (`circles-guard.ts`). It watches
 * one turn's tool-call outcomes and says when the session has gone in circles — the same
 * command rerun and failing without a passing attempt in between, or one file edited over and
 * over without settling. The thresholds are constants on purpose: they ride every agent turn,
 * and a mis-tuned guard that fires on honest work costs more than the loops it saves.
 */

/**
 * Consecutive failed runs of one command (its own runs; other commands may sit between them)
 * before the turn counts as a command circle. Three failures is the smallest streak a
 * change-then-rerun loop produces; two is a normal edit-test cycle.
 */
export const CIRCLE_FAILURES = 3;

/**
 * Edits touching one file inside a single turn before the turn counts as churn. Real work
 * edits a file a handful of times; six in one turn is almost always a write-check-rewrite
 * spiral the agent isn't stepping out of.
 */
export const CHURN_EDITS = 6;

/** How many redirect messages CodeDen sends in a row before it only cards the pattern. */
export const MAX_CONSECUTIVE_NUDGES = 3;

/** Collapse whitespace and trim: the same command spelled with different spacing is the same. */
export function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

export interface CircleVerdict {
  kind: "circle";
  /** The normalized command that kept failing. */
  command: string;
  /** Failed runs of it in this turn (at least `CIRCLE_FAILURES`). */
  failures: number;
}

export interface ChurnVerdict {
  kind: "churn";
  /** The file being edited over and over. */
  path: string;
  /** Edits touching it in this turn (at least `CHURN_EDITS`). */
  edits: number;
}

export type Verdict = CircleVerdict | ChurnVerdict;

/**
 * One turn's tool-call outcomes. Feed every completed `command` and `file_edit` call of the
 * turn; each method answers with the verdict that fired on this call, or undefined. A verdict
 * fires once per command or file per turn, whatever comes later.
 */
export class TurnTracker {
  /** Consecutive failed runs per normalized command — the "in a row" count. */
  private readonly streaks = new Map<string, number>();
  /** Edits per file path. */
  private readonly edits = new Map<string, number>();
  /** Verdicts already fired, by key (`circle:<cmd>`, `churn:<path>`), in fire order. */
  private readonly fired = new Map<string, Verdict>();

  /** A run of `command` failed: answers the circle verdict when one fires. */
  circle(command: string): CircleVerdict | undefined {
    const key = normalizeCommand(command);
    const streak = (this.streaks.get(key) ?? 0) + 1;
    this.streaks.set(key, streak);
    const fired = `circle:${key}`;
    if (streak < CIRCLE_FAILURES || this.fired.has(fired)) return undefined;
    const verdict: CircleVerdict = { kind: "circle", command: key, failures: streak };
    this.fired.set(fired, verdict);
    return verdict;
  }

  /** A run of `command` passed: its failure streak starts over. */
  passed(command: string): void {
    this.streaks.set(normalizeCommand(command), 0);
  }

  /** An edit touching `path` landed: answers the churn verdict when one fires. */
  edited(path: string): ChurnVerdict | undefined {
    const count = (this.edits.get(path) ?? 0) + 1;
    this.edits.set(path, count);
    const fired = `churn:${path}`;
    if (count < CHURN_EDITS || this.fired.has(fired)) return undefined;
    const verdict: ChurnVerdict = { kind: "churn", path, edits: count };
    this.fired.set(fired, verdict);
    return verdict;
  }

  /** Every verdict this turn has fired so far, in the order they fired. */
  verdicts(): Verdict[] {
    return [...this.fired.values()];
  }

  /** Whether anything fired in this turn. */
  get firedAnything(): boolean {
    return this.fired.size > 0;
  }
}

/** The card's message for a turn's verdicts, or null when none fired. */
export function circlesMessage(verdicts: Verdict[]): string | null {
  if (verdicts.length === 0) return null;
  const lines: string[] = [];
  for (const v of verdicts) {
    if (v.kind === "circle") {
      lines.push(`\`${v.command}\` failed ${v.failures} times in a row without a passing run.`);
    } else {
      lines.push(`\`${v.path}\` was edited ${v.edits} times in this turn without settling.`);
    }
  }
  return lines.join(" ");
}

/**
 * The redirect message CodeDen sends when a turn circles, as its own `codeden` message: the
 * turn is over by then (completed, or stopped by the guard).
 */
export function redirectMessage(verdicts: Verdict[]): string {
  return redirectBody(verdicts, "CodeDen stopped this turn: you were going in circles.");
}

/**
 * The redirect as a mid-turn steer on a provider that supports steering: the turn keeps
 * running, so the message says CodeDen stepped into it, not that it stopped it.
 */
export function steerMessage(verdicts: Verdict[]): string {
  return redirectBody(verdicts, "CodeDen stepped into this turn: you were going in circles.");
}

function redirectBody(verdicts: Verdict[], lead: string): string {
  const parts: string[] = [lead];
  for (const v of verdicts) {
    parts.push(
      v.kind === "circle"
        ? `- \`${v.command}\` failed ${v.failures} times in a row without a passing run.`
        : `- \`${v.path}\` was edited ${v.edits} times in this turn without settling.`,
    );
  }
  parts.push(
    "Don't rerun the same thing and hope for a different result. Instead:",
    "- Read the full error output and name the actual cause before changing anything.",
    "- Change one thing at a time, and say what you changed and why.",
    "- If the blocker is outside your reach (a missing dependency, permissions, the environment), stop and report it or ask for what you need instead of retrying.",
  );
  return parts.join("\n");
}
