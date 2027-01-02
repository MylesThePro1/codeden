import path from "node:path";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import {
  type RiskAssessment,
  isUnresolved,
  refusesAtUnrestricted,
} from "../policy/assessment";
import { str } from "../util/text";
import type { ClaudePolicy } from "./permissions";

/** The shell's current directory as Claude reports it: a `cd` in an earlier Bash call persists. */
export interface ShellState {
  dir?: string;
}

/** One tool call the Unrestricted level approved without asking, for the audit trail (§11.2). */
export interface AutoApproval {
  toolUseId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  risk: RiskAssessment;
}

/**
 * CodeDen's PreToolUse hook. It sees every tool call, including ones Claude would allow on
 * its own: refusals (read-only, plan mode, the hard refusals of Unrestricted) are denied
 * outright, gated calls are sent to `canUseTool` with `ask`, in every permission mode, and
 * what Unrestricted approves is reported to `onAutoApprove` for the audit trail.
 */
export function policyHook(
  policy: ClaudePolicy,
  shell: ShellState,
  onAutoApprove?: (approval: AutoApproval) => void,
  /** The project's `pre_tool` hooks: resolves to why the call is blocked, if it is. */
  projectHooks?: (
    toolName: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<string | undefined>,
): HookCallback {
  return async (hookInput, _toolUseId, options) => {
    const name = str(hookInput, "tool_name") ?? "";
    const toolInput = ((hookInput as { tool_input?: unknown }).tool_input ?? {}) as Record<
      string,
      unknown
    >;
    const cwd = str(hookInput, "cwd");
    if (cwd && (path.isAbsolute(cwd) || path.win32.isAbsolute(cwd))) shell.dir = cwd;
    // After CodeDen's own refusals, so a refused call runs no command; before the gate, so a
    // hook that lets a call through never skips its approval.
    const denied =
      policy.denial(name, toolInput, shell.dir) ??
      (await projectHooks?.(name, toolInput, options?.signal)) ??
      // Again: the permission level may have been tightened while a hook ran.
      (projectHooks && policy.denial(name, toolInput, shell.dir));
    if (denied) {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: denied,
        },
      };
    }
    const gate = policy.gate(name, toolInput, shell.dir);
    if (!gate.ask) {
      if (policy.level === "unrestricted" && onAutoApprove) {
        const risk = policy.riskOf(name, toolInput, shell.dir);
        // An unresolved path's second call is approved too (its first was refused with the
        // literal-path reason), so it is audited like every other Unrestricted approval.
        if (risk.risky && (!refusesAtUnrestricted(risk) || isUnresolved(risk))) {
          onAutoApprove({
            toolUseId: str(hookInput, "tool_use_id") ?? "",
            toolName: name,
            toolInput,
            risk,
          });
        }
      }
      return {};
    }
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: gate.reason,
      },
    };
  };
}
