import type { ApprovalAction } from "@codeden/contracts";

/** The classifier's verdict on one action: safe, or risky with the approval it needs. */
export type RiskAssessment =
  | { risky: false }
  | {
      risky: true;
      action: ApprovalAction;
      reason: string;
      /**
       * Touches CodeDen's own credential files (§15): asks at every level, Full included, is
       * refused for read-only sessions, and a remembered approval of the whole tool doesn't
       * cover it.
       */
      codeden?: true;
      /**
       * Asks at every level, Full included, like `codeden`, but without its read-only refusal:
       * writing an agent's own allow-list (`./agent-permissions`), which would let that agent
       * run what it lists without CodeDen asking, and reading an agent CLI's login
       * (`./provider-logins`), which would hand over the user's account.
       */
      always?: true;
      /**
       * With `always`: it asks only because the path or folder it changes is known when the
       * command runs, not because it names a guard (`./run-time-paths`).
       */
      unresolved?: true;
      /**
       * A read in another session's worktree under `<home>/wt/` (#50, narrowed on #70 review:
       * the rest of CodeDen's home keeps asking): Full runs it without asking, Auto and below
       * still ask, and read-only sessions still refuse it (`codeden`). Ordinary work (writes,
       * edits, deletes, dev commands) in another session's worktree under `<home>/wt/` carries
       * it without `codeden` (`worktreeRisk`): Full runs it, Auto asks, and it is never a
       * read-only refusal of the home. Ranked below every other risk, so it never hides one.
       */
      fullAllows?: true;
      /**
       * One of Full's explicit allow rules: Full runs it without asking, Auto and below still
       * ask. Only for actions a rule proves safe to repeat on the project's own repo or a
       * branch it may rewrite (`./git`, `./external-actions`), never for a risk the classifier
       * could not read. Ranked like `fullAllows`: below every risk Full still asks about, so it
       * never hides one.
       */
      fullApproves?: true;
    };

export const SAFE: RiskAssessment = { risky: false };

export const risky = (action: ApprovalAction, reason: string): RiskAssessment => ({
  risky: true,
  action,
  reason,
});

/**
 * Ordinary work in another session's worktree under `<home>/wt/` (#50): Full runs it, Auto
 * asks. Never set for a secrets file, a credential-looking name, or anything outside `wt/`.
 */
export const worktreeRisk = (reason: string): RiskAssessment => ({
  risky: true,
  action: "outside_worktree",
  reason,
  fullAllows: true,
});

/** True for a verdict Full allows (`fullAllows`): a home read, or sibling-worktree work. */
export const allowsAtFull = (risk: RiskAssessment): boolean =>
  risk.risky && risk.fullAllows === true;

/** True for a verdict one of Full's explicit allow rules approves (`fullApproves`). */
export const approvesAtFull = (risk: RiskAssessment): boolean =>
  risk.risky && risk.fullApproves === true;

/** True for a verdict that asks only because the path is known when the command runs. */
export const isUnresolved = (risk: RiskAssessment): boolean =>
  risk.risky && risk.unresolved === true;

/** True for a verdict on CodeDen's own credential files. */
export const touchesCodeden = (risk: RiskAssessment): boolean =>
  risk.risky && risk.codeden === true;

/**
 * True for a verdict every level asks about: CodeDen's credentials, an agent's allow-list, an
 * agent CLI's login.
 */
export const asksAtEveryLevel = (risk: RiskAssessment): boolean =>
  risk.risky && (risk.codeden === true || risk.always === true);

/**
 * True for a verdict Full still asks about: what every level asks about, and the truly
 * dangerous set the owner named for #17: secrets and credentials, writes or deletes outside
 * the workspace, force pushes and other destructive git, and code downloaded to run. A verdict
 * one of Full's explicit allow rules approves (`fullApproves`: its own repo's issue and PR
 * writes, a lease force-push of an unprotected branch) is not in it.
 */
export const asksAtFull = (risk: RiskAssessment): boolean =>
  risk.risky &&
  !allowsAtFull(risk) &&
  !approvesAtFull(risk) &&
  (asksAtEveryLevel(risk) ||
    risk.action === "outside_worktree" ||
    risk.action === "secrets" ||
    risk.action === "git_destructive" ||
    risk.action === "network");

/**
 * True for a verdict Unrestricted refuses instead of approving (§11.2). Unrestricted never
 * asks, so every verdict that reached an approval under Full is either approved or refused;
 * these stay refused, because approving them would hand the agent the means to take over
 * CodeDen, the user's accounts or the machine:
 * - CodeDen's own home and credential files (`codeden`), except the sibling-worktree
 *   allowance Full already has (`fullAllows`; `inWorktrees` withdraws it for a may-train
 *   model, so the data-policy guard #10/#45/#81/#94 still refuses there);
 * - secrets access: secrets files, agent CLIs' logins, environment dumps;
 * - agents' own allow-lists (a write that would switch CodeDen's approvals off);
 * - command lines and location walks the classifier cannot judge (`always` on anything but
 *   an external action, which Unrestricted approves: opting out of asking covers publishing
 *   and deploying too, and those are audited instead).
 */
export function refusesAtUnrestricted(risk: RiskAssessment): boolean {
  if (!risk.risky) return false;
  if (risk.codeden === true && risk.fullAllows !== true) return true;
  if (risk.action === "secrets") return true;
  return risk.always === true && risk.action !== "other";
}

/** The reason an Unrestricted refusal shows the agent: what it may not do, and what to do instead. */
export function unrestrictedRefusal(risk: RiskAssessment): string {
  const what = risk.risky ? risk.reason : "This action";
  return (
    `Refused even at Unrestricted: ${what}. ` +
    "Unrestricted never asks, but it does not hand over CodeDen's own credentials, an agent's login or allow-list, a secrets file, or an action the classifier can't read. " +
    "Find another way that stays inside the worktree, or report what you needed and why."
  );
}

/**
 * How severe a verdict is: the highest permission level that still asks about it. CodeDen's own
 * credentials (every level asks, and read-only sessions are refused) come before what else every
 * level asks about, then a write outside the worktree, which Full asks about, then the risks only
 * Auto asks about, then no risk.
 */
function severity(risk: RiskAssessment): number {
  if (!risk.risky) return 0;
  // What Full allows ranks above no risk at all, and below every risk that asks.
  if (risk.fullAllows === true || risk.fullApproves === true) return 0.5;
  if (risk.codeden === true) return 5;
  if (risk.always === true) return risk.unresolved ? 3 : 4;
  return risk.action === "outside_worktree" ? 2 : 1;
}

/**
 * The verdict for several checks of one action, or for the parts of one command: the most severe
 * (`severity`), and the first of those, whatever their order. So a risk a level allows (a force
 * push at Full) never hides one it asks about (a delete outside the worktree) (#627).
 */
export function mostSevere(risks: readonly RiskAssessment[]): RiskAssessment {
  let worst: RiskAssessment = SAFE;
  for (const risk of risks) {
    if (severity(risk) > severity(worst)) worst = risk;
  }
  return worst;
}
