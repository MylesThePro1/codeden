import { z } from "zod";
import { Id, Timestamp } from "./common";
import { ModelDataPolicy } from "./provider";

/**
 * Staged/durable project memory (#84): knowledge distilled from a session before compaction.
 * A flush writes `staged` entries only; a person inspects/edits them, and approving one promotes
 * it to `durable`, the per-project memory later sessions in the same project recall. Nothing is
 * promoted automatically.
 */

/** What a memory entry remembers. */
export const MemoryEntryKind = z.enum([
  "decision",
  "fact",
  "open_thread",
  "file_pointer",
  "skill_suggestion",
]);
export type MemoryEntryKind = z.infer<typeof MemoryEntryKind>;

/** Staged: distilled, waiting for review. Durable: approved project memory. Rejected: dropped. */
export const MemoryEntryState = z.enum(["staged", "durable", "rejected"]);
export type MemoryEntryState = z.infer<typeof MemoryEntryState>;

/** One distilled memory entry, with the model that produced it and what that flush cost in text. */
export const MemoryEntry = z.object({
  id: Id,
  projectId: Id,
  kind: MemoryEntryKind,
  text: z.string().min(1).max(4_000),
  state: MemoryEntryState,
  /** The session the entry was flushed from. */
  sourceSessionId: Id,
  /** The source session's turns the flush read. */
  sourceTurnIds: z.array(Id).default([]),
  /** The utility provider/model that distilled the entry, and its data-use label at that time. */
  providerId: z.string(),
  modelId: z.string().nullable(),
  dataPolicy: ModelDataPolicy.prefault({
    training: "unknown",
    retention: "unknown",
    source: null,
    checkedAt: null,
  }),
  /** Transcript characters sent to the model for this flush (the hard-capped input). */
  inputChars: z.int().nonnegative().default(0),
  /** Characters the model answered for this flush. */
  outputChars: z.int().nonnegative().default(0),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  /** When a staged entry was approved (durable) or rejected; null while staged. */
  decidedAt: Timestamp.nullable(),
  /**
   * For an approved `skill_suggestion` (decision 284): the absolute path of the `SKILL.md` the approval
   * wrote, once, inside the project folder. Null while staged (nothing is written before a
   * person approves) and for every other kind.
   */
  skillPath: z.string().nullable().default(null),
});
export type MemoryEntry = z.infer<typeof MemoryEntry>;

/** `GET /api/memory`: a project's entries, optionally only those in one state. */
export const ListMemoryQuery = z.object({
  projectId: Id.optional(),
  state: MemoryEntryState.optional(),
});
export type ListMemoryQuery = z.infer<typeof ListMemoryQuery>;

/** The answer to `GET /api/memory`. */
export const MemoryEntriesResponse = z.object({ entries: z.array(MemoryEntry) });
export type MemoryEntriesResponse = z.infer<typeof MemoryEntriesResponse>;

/** `PATCH /api/memory/:id`: edit a staged entry's text before deciding it. */
export const UpdateMemoryEntryRequest = z.object({ text: z.string().min(1).max(4_000) });
export type UpdateMemoryEntryRequest = z.infer<typeof UpdateMemoryEntryRequest>;

/**
 * The pre-compaction flush (#84): off by default, so enabling it is the owner's explicit choice
 * (each flush is a utility-model call). The caps are hard: a flush never sends more transcript
 * than `maxTranscriptChars`, and never stages more than `maxEntriesPerFlush` entries of at most
 * `maxEntryChars` characters each.
 */
export const MemoryFlushSettings = z.object({
  enabled: z.boolean().default(false),
  /**
   * Promote some flushed entries straight to durable memory without a review step. Off by
   * default, and worth turning on only when manual approvals become the fatigue the flush was
   * meant to remove: even then only low-risk kinds (`fact`, `file_pointer`) auto-approve —
   * `decision` and `open_thread` entries always wait staged for a person, and a
   * `skill_suggestion` does too (a skill changes every later session, so it always needs a
   * person, decision 284). Auto-approved entries are still shown in the inbox and can be rejected
   * (retracted) there; nothing auto-acts invisibly.
   */
  autoApprove: z.boolean().default(false),
  /**
   * A flush is deferred (not sent) while its utility provider has less than this share of a
   * rate-limit window left, so distillation never spends scarce limit budget ahead of real
   * work: the next compaction after the window resets flushes instead. 0 turns the deferral off.
   */
  minRemainingLimitPercent: z.int().min(0).max(100).default(10),
  maxTranscriptChars: z.int().min(1_000).max(24_000).default(24_000),
  maxEntriesPerFlush: z.int().min(1).max(20).default(8),
  maxEntryChars: z.int().min(50).max(2_000).default(500),
});
export type MemoryFlushSettings = z.infer<typeof MemoryFlushSettings>;
