import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * Owner decisions (Control page, #216): a decision recorded once and followed by every session.
 * A newer decision on the same scope + topic replaces the older one (superseded), history kept.
 * Global decisions apply to every project; project decisions apply to one project.
 */

export const DecisionScopeKind = z.enum(["global", "project"]);
export type DecisionScopeKind = z.infer<typeof DecisionScopeKind>;

export const DecisionScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("global") }),
  z.object({ kind: z.literal("project"), projectId: Id }),
]);
export type DecisionScope = z.infer<typeof DecisionScope>;

export const DecisionStatus = z.enum(["active", "superseded"]);
export type DecisionStatus = z.infer<typeof DecisionStatus>;

/** The key a topic is the same under: case, spacing and trailing punctuation ignored. */
export function normalizeDecisionTopic(topic: string): string {
  return topic
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.?!:;,.]+$/u, "");
}

/** A recorded owner decision. Only the newest active decision per scope+topic is followed. */
export const Decision = z.object({
  id: Id,
  scope: DecisionScope,
  /** The topic as the owner wrote it. */
  topic: z.string().min(1),
  /** Normalized topic key used for supersession (same scope + topicKey => replaces). */
  topicKey: z.string().min(1),
  body: z.string().min(1),
  createdBy: z.literal("owner"),
  createdAt: Timestamp,
  /** The decision this one replaced, or null. */
  supersedesId: Id.nullable(),
  status: DecisionStatus,
});
export type Decision = z.infer<typeof Decision>;

/** `POST /api/control/decisions`: record a decision (supersedes same scope+topic). */
export const RecordDecisionRequest = z.object({
  scope: DecisionScope,
  topic: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000),
});
export type RecordDecisionRequest = z.infer<typeof RecordDecisionRequest>;

/** A topic's active decision plus the decisions it replaced, newest first. */
export const DecisionTopicHistory = z.object({
  active: Decision,
  /** Superseded decisions this topic replaced, newest first (may be empty). */
  history: z.array(Decision),
});
export type DecisionTopicHistory = z.infer<typeof DecisionTopicHistory>;

/** Active decisions and history for one scope (global, or one project). */
export const DecisionScopeGroup = z.object({
  scope: DecisionScope,
  /** Project name when scope is a project; null for global. */
  projectName: z.string().nullable(),
  topics: z.array(DecisionTopicHistory),
});
export type DecisionScopeGroup = z.infer<typeof DecisionScopeGroup>;

/** `GET /api/control/decisions`: active decisions per scope, with history. */
export const ListDecisionsResponse = z.object({
  groups: z.array(DecisionScopeGroup),
});
export type ListDecisionsResponse = z.infer<typeof ListDecisionsResponse>;

/** `POST /api/control/decisions` response. */
export const RecordDecisionResponse = z.object({
  decision: Decision,
  /** The decision it superseded, if any. */
  superseded: Decision.nullable(),
});
export type RecordDecisionResponse = z.infer<typeof RecordDecisionResponse>;
