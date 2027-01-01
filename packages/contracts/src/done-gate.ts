import { z } from "zod";
import type { Session } from "./entities/session";
import { isFactorySession } from "./work";

/**
 * Whether the server's done gate applies to a session's done-claim in a project whose
 * `.codeden/project.json` is `config` (#576): only agent sessions with a linked issue, not
 * read-only (review sessions start read-only), not factory-started (the factory gates its own
 * items), and never when the project turned the gate off (`doneGate: false`). A missing or
 * invalid config keeps the default on.
 */
export function doneGateEligible(
  session: Pick<Session, "role" | "autonomy" | "issue" | "startedBy">,
  config: { doneGate?: boolean } | null | undefined,
): boolean {
  if (config?.doneGate === false) return false;
  if (session.role !== "agent") return false;
  if (session.autonomy === "read_only") return false;
  if (session.issue == null) return false;
  if (isFactorySession(session)) return false;
  return true;
}

/** `NoticeItem.code` of the done gate's verdict card in a transcript (#578). */
export const DONE_GATE_NOTICE = "done_gate";

/** Failed gate rounds before CodeDen stops sending the session back and escalates to the inbox. */
export const DONE_GATE_MAX_ROUNDS = 3;

/**
 * How a gate verdict ended (#578):
 * - `passed`: the evidence covers the done claim, the gate is satisfied for that head commit;
 * - `failed`: the evidence is missing something and rounds are left, so the session is sent back;
 * - `cap_reached`: still missing after `DONE_GATE_MAX_ROUNDS` failed rounds, the inbox is told.
 */
export const DoneGateOutcome = z.enum(["passed", "failed", "cap_reached"]);
export type DoneGateOutcome = z.infer<typeof DoneGateOutcome>;

/**
 * `data` of a done gate verdict card (`NoticeItem` with `code: DONE_GATE_NOTICE`), written into
 * the turn the gate ran in. The cards are the gate's own record: the failed ones count the
 * rounds, and a head commit with a `passed` or `cap_reached` card is never gated again.
 */
export const DoneGateData = z.object({
  outcome: DoneGateOutcome,
  /** The pull request head commit the verdict was made for; null when the session has none. */
  headSha: z.string().nullable(),
  /** Failed rounds so far, this verdict included when it failed. */
  round: z.int().nonnegative(),
  maxRounds: z.int().positive(),
  /** What the evidence is missing, in the gate's order; empty when the gate passed. */
  missing: z.array(z.string()).default([]),
});
export type DoneGateData = z.infer<typeof DoneGateData>;

/** The id of a verdict's card: one per head commit, outcome and round. */
export function doneGateItemId(data: Pick<DoneGateData, "headSha" | "outcome" | "round">): string {
  return `done-gate-${data.headSha?.slice(0, 12) ?? "none"}-${data.outcome}-${data.round}`;
}

/** The card's one line: `gate: passed at abc1234` or `gate: failed at abc1234 (round 1 of 3): ...`. */
export function doneGateCardMessage(data: DoneGateData): string {
  const head = data.headSha ? ` at ${data.headSha.slice(0, 7)}` : "";
  if (data.outcome === "passed") return `gate: passed${head}`;
  const missing = data.missing.length > 0 ? data.missing.join("; ") : "the evidence is incomplete";
  const cap = data.outcome === "cap_reached" ? "; escalated to the inbox" : "";
  return `gate: failed${head} (round ${data.round} of ${data.maxRounds}${cap}): ${missing}`;
}

/** What CodeDen tells the session when the gate failed: exactly what is missing. */
export function doneGateMessage(data: DoneGateData): string {
  const head = data.headSha ? ` at ${data.headSha.slice(0, 7)}` : "";
  const items = data.missing.map((m) => `- ${m}`).join("\n");
  const next =
    data.outcome === "cap_reached"
      ? `The gate has stopped after ${data.round} failed rounds and left this in the inbox.`
      : "Fix these, push a new commit, then call finish again.";
  return `The done gate is not satisfied${head} (round ${data.round} of ${data.maxRounds}):\n${items}\n${next}`;
}
