import type { AutonomyLevel } from "@codeden/contracts";
import { agentPermissionsWrite } from "./agent-permissions";
import type { RiskAssessment } from "./assessment";
import { codedenAccess, outsideGuards } from "./codeden-home";
import type { PathContext } from "./paths";
import { UNRESOLVED, unresolvedRisk } from "./variables";

/** A variable or substitution a path starts with: `$X/`, `${X}/`, `$(cmd)/`. */
const UNKNOWN_START = /^(?:\$[\w:]+|\$\{[^}]*\}|\$\(.*\)|`[^`]*`)(?=[\\/]+[^\\/])/s;
/** `${X:-/path}`, `${X-/path}`, `${X:=/path}`: the path it stands for when `X` isn't set. */
const DEFAULT = /\$\{\w+:?[-=]([^{}]*)\}/g;

/**
 * The verdict for a change to `target`, only known when the command runs. It isn't `unresolved`
 * when the path shows a guard all the same (`~/.codex/$X`, `${X:-~/.codex}`, or
 * `$X/.codex/auth.json`, read as if `$X` were the home): the user is asked about that one.
 */
export function unresolvedChange(
  target: string,
  ctx: PathContext,
  reason = `Writes ${target}, ${UNRESOLVED}`,
): RiskAssessment {
  const paths = [target, target.replace(UNKNOWN_START, "~"), target.replace(DEFAULT, "$1")];
  const guarded = paths.some((path) => {
    const guards = outsideGuards(path, ctx);
    const outside = !guards.unresolved && (guards.codeden || guards.always);
    return outside || codedenAccess(path, ctx) !== undefined || agentPermissionsWrite(path, ctx);
  });
  return guarded
    ? { risky: true, action: "outside_worktree", reason, always: true }
    : unresolvedRisk(reason);
}

/**
 * Commands that write or delete a path only known when they run, at Unrestricted (§11.2).
 * The agent can nearly always write the path out, so the first such call is refused with a reason
 * that says so, instead of waiting for the user; the same call sent again is approved and audited,
 * as Unrestricted approves what it doesn't refuse. Only for providers that hand a refusal's reason
 * to the agent: ACP has no field for it.
 */
export class RunTimePaths {
  private readonly refused = new Set<string>();

  /** Why this call is refused, the first time it is seen, or undefined. `key`: the exact call. */
  refusal(level: AutonomyLevel, risk: RiskAssessment, key: string): string | undefined {
    if (level !== "unrestricted" || !risk.risky || !risk.unresolved) return undefined;
    if (this.refused.has(key)) return undefined;
    this.refused.add(key);
    return `Not run: CodeDen can't tell which path this changes. ${risk.reason}. Run it again with the literal path in the command itself: one command per path instead of a loop variable, and look a value up first in a separate command if you need it.`;
  }
}
