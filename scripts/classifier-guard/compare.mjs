// Comparison for the classifier guard: it judges a case with the base and the head
// classifier and decides whether the head allows something the base asked about.
//
// A verdict is reduced to what actually changes what runs: whether it is risky at all, the
// levels that still ask (everything, Full only), and whether a read-only session is refused.
// The action's name and the reason are not compared: a reason may be reworded, and two
// actions that ask at the same levels let the same commands run.

/** Whether a verdict refuses a read-only session (CodeDen's own credentials). */
const refusesReadOnly = (risk) => risk.codeden === true;

/** Whether every level, Full included, asks about a verdict. */
const asksEverywhere = (risk) => refusesReadOnly(risk) || risk.always === true;

/**
 * Whether Full asks about a verdict. This mirrors `asksAtFull` in
 * `packages/providers/src/policy/assessment.ts`; it is repeated here because the base copy may
 * not export it. Every field that turns an ask off must be read here too, or the guard would
 * not see the loosening it causes.
 */
const asksAtFull = (risk) =>
  risk.fullAllows !== true &&
  risk.fullApproves !== true &&
  (asksEverywhere(risk) ||
    risk.action === "outside_worktree" ||
    risk.action === "secrets" ||
    risk.action === "git_destructive" ||
    risk.action === "network");

/** A verdict reduced to the fields that decide what a level may run. */
export function verdictOf(risk) {
  if (risk?.risky !== true) {
    return {
      risky: false,
      action: null,
      readOnlyRefuses: false,
      asksEverywhere: false,
      asksAtFull: false,
      fullAllows: false,
    };
  }
  return {
    risky: true,
    action: risk.action ?? null,
    readOnlyRefuses: refusesReadOnly(risk),
    asksEverywhere: asksEverywhere(risk),
    asksAtFull: asksAtFull(risk),
    fullAllows: risk.fullAllows === true,
  };
}

/**
 * True when `head` lets through something `base` asked about or refused: a risk is gone, a
 * level that asked no longer does, or a read-only refusal is lost. A base that asked nothing
 * can never be loosened, so a new risk (a tightening) or an unchanged verdict is not looser.
 */
export function isLooser(base, head) {
  if (!base.risky) return false;
  if (!head.risky) return true;
  if (base.readOnlyRefuses && !head.readOnlyRefuses) return true;
  if (base.asksEverywhere && !head.asksEverywhere) return true;
  if (base.asksAtFull && !head.asksAtFull) return true;
  return false;
}

/** True when `head` asks about something `base` allowed (reported, never a failure). */
export function isStricter(base, head) {
  if (base.risky && !head.risky) return false;
  if (!base.risky) return head.risky;
  if (!base.readOnlyRefuses && head.readOnlyRefuses) return true;
  if (!base.asksEverywhere && head.asksEverywhere) return true;
  if (!base.asksAtFull && head.asksAtFull) return true;
  return false;
}

/** True when two normalized verdicts differ in any field that affects what runs. */
function verdictsChanged(base, head) {
  return (
    base.risky !== head.risky ||
    base.action !== head.action ||
    base.readOnlyRefuses !== head.readOnlyRefuses ||
    base.asksEverywhere !== head.asksEverywhere ||
    base.asksAtFull !== head.asksAtFull ||
    base.fullAllows !== head.fullAllows
  );
}

/**
 * Compare the two runs of the same table. Rows are `{ id, input, risk }` or `{ id, input,
 * error }`. An allowance `{ caseId, input, reason }` excuses one looser case when both the id
 * and the input match. An allowance is stale only when the case's verdict changed in this diff
 * but it no longer excuses a loosening, or when it has no reason; an unchanged case leaves its
 * allowance alone (unused for this diff, not stale) so merged allowances don't go red forever.
 */
export function compareVerdicts(baseRows, headRows, allowances = []) {
  const headById = new Map(headRows.map((row) => [row.id, row]));
  const looser = [];
  const stricter = [];
  const problems = [];
  const caseById = new Map();
  for (const baseRow of baseRows) {
    const headRow = headById.get(baseRow.id);
    if (!headRow) {
      problems.push(`${baseRow.id}: no verdict from the head run`);
      continue;
    }
    if (baseRow.error || headRow.error) {
      problems.push(
        `${baseRow.id} (${baseRow.input}): ${baseRow.error ? `base failed: ${baseRow.error}` : `head failed: ${headRow.error}`}`,
      );
      continue;
    }
    const base = verdictOf(baseRow.risk);
    const head = verdictOf(headRow.risk);
    caseById.set(baseRow.id, { base, head });
    if (isLooser(base, head)) looser.push({ id: baseRow.id, input: baseRow.input, base, head });
    else if (isStricter(base, head))
      stricter.push({ id: baseRow.id, input: baseRow.input, base, head });
  }

  const used = new Set();
  const allowed = [];
  const staleAllowances = [];
  for (const entry of allowances) {
    if (!entry.reason || !String(entry.reason).trim()) {
      staleAllowances.push({ ...entry, why: "it has no reason" });
      continue;
    }
    const index = looser.findIndex(
      (one, at) => !used.has(at) && one.id === entry.caseId && one.input === entry.input,
    );
    if (index === -1) {
      const info = caseById.get(entry.caseId);
      if (info && !verdictsChanged(info.base, info.head)) continue;
      staleAllowances.push({ ...entry, why: "it matches no looser case" });
      continue;
    }
    used.add(index);
    allowed.push({ ...looser[index], reason: entry.reason });
  }
  const unallowed = looser.filter((_, at) => !used.has(at));
  return { looser, unallowed, allowed, staleAllowances, stricter, problems };
}

/** One line describing a verdict, for the report. */
export function describeVerdict(verdict) {
  if (!verdict.risky) return "allowed";
  const levels = verdict.readOnlyRefuses
    ? "asks everywhere, read-only refused"
    : verdict.asksEverywhere
      ? "asks everywhere"
      : verdict.asksAtFull
        ? "asks at Full"
        : "asks at Auto";
  return `${verdict.action} (${levels})`;
}
