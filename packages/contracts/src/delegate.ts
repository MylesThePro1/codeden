import { z } from "zod";
import { Usage } from "./agent-events";
import { AutonomyLevel, Id, ProviderId, ReasoningEffort, Timestamp } from "./common";
import { Session } from "./entities/session";

/**
 * Cross-provider delegation from a coding session (#88): an agent session hands a bounded piece
 * of work to an ordinary child session (any provider/model), linked by `parentSessionId`, and
 * receives the results back as one batched message per group. The child is a normal session in
 * every other respect: its turns are ledger rows, its approvals wait in the user's inbox, and
 * nothing it does approves itself.
 */

/** How many delegate children one parent may have working at once on this class of box. */
export const DELEGATE_CAP_DEFAULT = 3;

/** Quiet for this long about a delegate child: the parent is told it may have stalled. */
export const DELEGATE_STALL_WARN_MS = 450_000;
/** Quiet for this long: the parent is told again, more strongly. */
export const DELEGATE_STALL_CRITICAL_MS = 1_200_000;

/** Named delegation shapes: an architect proposes, an editor implements, a review only reads. */
export const DelegatePreset = z.enum(["architect", "editor", "review"]);
export type DelegatePreset = z.infer<typeof DelegatePreset>;

/**
 * Where a delegate child works: `none` shares the parent session's folder (so its edits and the
 * changes it reviews are the parent's own), `copy` gets a fresh worktree of its own.
 */
export const DelegateWorktree = z.enum(["none", "copy"]);
export type DelegateWorktree = z.infer<typeof DelegateWorktree>;

/** Bound on a caller-supplied output schema (serialized JSON), so a brief stays a brief. */
export const DELEGATE_SCHEMA_MAX_CHARS = 16_000;

/**
 * A caller-supplied JSON Schema for a delegate child's result. Its nested parts stay
 * unconstrained here on purpose: a full JSON value schema is recursive, and some providers
 * refuse a tool whose schema references itself (the model never sees this tool's schema
 * otherwise). The value is kept whole and checked with Ajv where it is used
 * (`compileDelegateSchema`), so the child still gets the exact schema the parent wrote.
 */
export const DelegateOutputSchema = z.union([z.boolean(), z.record(z.string(), z.unknown())]);

/**
 * `delegate_task` input: the goal and context for one child session. `group` batches results:
 * children in one group come back as a single message to the parent, held until `groupSize`
 * children of the group have reported (or, without a size, until the group's completions go
 * quiet). Without a group the child is a group of one.
 */
export const DelegateTaskRequest = z.object({
  goal: z.string().trim().min(1).max(10_000),
  context: z.string().max(40_000).optional(),
  /** Provider id; omitted (or `auto`) delegates on the parent session's own provider. */
  provider: ProviderId.optional(),
  /**
   * Model on that provider, by its full id exactly as the provider lists it (never a bare
   * shorthand); omitted: the parent's model on its own provider, else the provider's
   * default. Still subject to the project's data-use block (#10).
   */
  model: z.string().trim().min(1).optional(),
  effort: ReasoningEffort.optional(),
  /** Large-context mode (`Session.largeContext`); the description says when to use it. */
  largeContext: z
    .boolean()
    .optional()
    .describe(
      "Large-context mode. Leave it off for almost all work: the session then compacts at its role's token cap, which keeps turns fast and focused. Turn it on only when the work genuinely has to hold a very large amount at once that summaries would lose: a whole-repository audit or security sweep, a migration or refactor that must see most of a codebase together, or analysis of huge logs or transcripts. Say why in the purpose.",
    ),
  /**
   * The child's permission level. Normally the effective level is the lower of this, the
   * parent's and any preset's cap: a delegate child never holds more permission than its
   * parent. When the user's default is Unrestricted, a non-read-only child runs Unrestricted
   * instead (#699), and a read-only child (preset `architect`/`review`, or
   * `read_only` named here) stays read-only.
   */
  autonomy: AutonomyLevel.optional(),
  /** `none` (the parent's folder; the default) or `copy` (the child's own worktree). */
  worktree: DelegateWorktree.optional(),
  /** A named shape (`architect` / `editor` / `review`); presets cap permissions (see above). */
  preset: DelegatePreset.optional(),
  /**
   * A JSON Schema the child's result must match. One bounded correction turn tries to fix a
   * mismatch; after that the raw result is kept and flagged `schema_valid: false`.
   */
  outputSchema: DelegateOutputSchema.optional(),
  /** Batch name for grouped results (per parent). */
  group: z.string().trim().min(1).max(100).optional(),
  /** How many children this group waits for before its one message is sent. */
  groupSize: z.int().min(1).max(20).optional(),
  /** Narrows overlap detection for the child start, as `start_session`'s `scope`. */
  scope: z
    .object({ paths: z.array(z.string()).optional(), area: z.string().optional() })
    .optional(),
});
export type DelegateTaskRequest = z.infer<typeof DelegateTaskRequest>;

/** The harder cap a preset puts on a child's permissions; null means the preset caps nothing. */
export function delegatePresetCap(preset: DelegatePreset | undefined): AutonomyLevel | null {
  return preset === "architect" || preset === "review" ? "read_only" : null;
}

/** Permission levels from least to most powerful (§11.2), for `minAutonomy`. */
const AUTONOMY_ORDER: readonly AutonomyLevel[] = [
  "read_only",
  "supervised",
  "auto",
  "full",
  "unrestricted",
];

/** The lower of two permission levels (a delegate child never exceeds its parent unless the default is Unrestricted). */
export function minAutonomy(a: AutonomyLevel, b: AutonomyLevel): AutonomyLevel {
  return AUTONOMY_ORDER.indexOf(a) <= AUTONOMY_ORDER.indexOf(b) ? a : b;
}

/** What a delegate start records with the child at spawn (kept in its start metadata). */
export const DelegateLink = z.object({
  /** This delegation's id, generated before the child session exists (its work key carries it). */
  id: Id,
  /** The session that delegated this child. */
  parentSessionId: Id,
  /** The batch this child's result belongs to (the delegation id when the caller named none). */
  group: z.string().min(1).max(100),
  groupSize: z.int().min(1).max(20).optional(),
  preset: DelegatePreset.optional(),
  goal: z.string().min(1),
  outputSchema: DelegateOutputSchema.optional(),
});
export type DelegateLink = z.infer<typeof DelegateLink>;

/** Where a delegate child's reporting has got to. */
export const DelegateState = z.enum(["running", "done", "delivered"]);
export type DelegateState = z.infer<typeof DelegateState>;

/**
 * A delegate child's record, kept with its start metadata and updated as it reports: whether
 * its result matched the requested schema, how many correction turns it was given, how far its
 * stall signal has gone, and when its group result reached the parent.
 */
export const DelegateRecord = DelegateLink.extend({
  state: DelegateState.default("running"),
  /** Correction turns sent for a schema mismatch (at most one, ever). */
  corrections: z.int().nonnegative().default(0),
  /** Whether the kept result matched `outputSchema`; absent until the child first reports. */
  schemaValid: z.boolean().optional(),
  /** Why the kept result is flagged invalid (also set when the child failed or was stopped). */
  schemaErrors: z.array(z.string()).optional(),
  /** The result text kept for the grouped message (bounded), once the child has reported. */
  resultText: z.string().optional(),
  /** The child's last recorded activity, for the quiet (stall) signal. */
  lastActivityAt: Timestamp.optional(),
  /** Stall levels already signalled to the parent (1 warn, 2 critical). */
  stalledLevel: z.int().nonnegative().default(0),
  /** Inbox item ids the parent has already been told about (approvals and questions). */
  approvalNotified: z.array(Id).default([]),
  deliveredAt: Timestamp.nullable().optional(),
});
export type DelegateRecord = z.infer<typeof DelegateRecord>;

/** A bounded slug for a group or goal: lowercase words joined by `-`. */
export function delegateSlug(text: string, maxLength = 40): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/, "");
  return slug || "group";
}

/** The work key a delegate child starts with: unique per delegation, grouped by its batch. */
export function delegateWorkKey(group: string, delegationId: string): string {
  return `delegate:${delegateSlug(group)}:${delegationId.slice(0, 8).toLowerCase()}`;
}

/** Whether a work key belongs to a delegate child (`delegate:<group>:<id>`). */
export function isDelegateWorkKey(workKey: string): boolean {
  return workKey.startsWith("delegate:");
}

/**
 * One delegate child as a parent session sees it: its session row, its delegate record (goal,
 * group, state, result) and the accumulated usage the ledger holds for it so far. Read-only view
 * data; nothing here is a new event.
 */
export const DelegateChild = z.object({
  session: Session,
  record: DelegateRecord,
  usage: Usage.nullable(),
});
export type DelegateChild = z.infer<typeof DelegateChild>;

/** Alias for {@link DelegateChild}. */
export const DelegateChildView = DelegateChild;
export type DelegateChildView = DelegateChild;
/** Alias for {@link DelegateChild}. */
export const DelegateChildEntry = DelegateChild;
export type DelegateChildEntry = DelegateChild;

/** All of a parent session's delegate children, oldest first (as `childrenOf` returns them). */
export const DelegateChildren = z.array(DelegateChild);
export type DelegateChildren = z.infer<typeof DelegateChildren>;
/** Alias for {@link DelegateChildren}. */
export const DelegateChildrenResponse = DelegateChildren;
export type DelegateChildrenResponse = DelegateChildren;
/** Alias for {@link DelegateChildren}. */
export const DelegateChildrenList = DelegateChildren;
export type DelegateChildrenList = DelegateChildren;
