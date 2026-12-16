import { z } from "zod";
import { Id, Timestamp } from "./common";
import { SessionStatus } from "./entities/session";

/**
 * Send once (the Control page): one instruction split into a part per project, previewed and
 * edited, then sent as one tracked batch. Each part becomes an agent session in its project and
 * is followed here until it is done.
 */

/**
 * How one part stands. `pending` before the batch is sent, `unassigned` when no project was
 * chosen, `conflict` when the start matched other running work and was not started, `skipped`
 * when the caller's conflict decision was to skip it; otherwise the session's own status.
 */
export const SendOncePartStatus = z.union([
  z.literal("pending"),
  z.literal("unassigned"),
  z.literal("conflict"),
  z.literal("skipped"),
  SessionStatus,
]);
export type SendOncePartStatus = z.infer<typeof SendOncePartStatus>;

/** A part as it is edited before sending: one project and the instruction for it. */
export const SendOncePart = z.object({
  /** Stable within its preview, so an edit or a result maps back to the same part. */
  id: Id,
  projectId: Id.nullable(),
  projectName: z.string().nullable().optional(),
  text: z.string().min(1),
  /** One line for the session's purpose and title; derived from the text when omitted. */
  title: z.string().nullable().optional(),
});
export type SendOncePart = z.infer<typeof SendOncePart>;

/** A part of a preview: the editable part plus why it did (not) get a project. */
export const SendOncePreviewPart = SendOncePart.extend({
  assigned: z.boolean(),
  reason: z.string().nullable(),
});
export type SendOncePreviewPart = z.infer<typeof SendOncePreviewPart>;

/** The split of one instruction, editable until it is sent. */
export const SendOncePreview = z.object({
  id: Id,
  originalText: z.string(),
  parts: z.array(SendOncePreviewPart).min(1),
  /**
   * The project group this preview was planned from (a cross-project change, #34); null or
   * absent for a plain Send once across every project. Stamped onto the sent batch.
   */
  groupId: Id.nullable().optional(),
  createdAt: Timestamp,
});
export type SendOncePreview = z.infer<typeof SendOncePreview>;

/** `POST /api/orchestration/orchestrator/preview-send-once`. */
export const PreviewSendOnceRequest = z.object({
  text: z.string().trim().min(1).max(200_000),
});
export type PreviewSendOnceRequest = z.infer<typeof PreviewSendOnceRequest>;

/** `PATCH /api/orchestration/orchestrator/preview-send-once/:previewId`: the edited parts. */
export const UpdateSendOncePreviewRequest = z.object({
  parts: z.array(SendOncePreviewPart).min(1).max(100),
});
export type UpdateSendOncePreviewRequest = z.infer<typeof UpdateSendOncePreviewRequest>;

/** `POST /api/orchestration/orchestrator/send-once`: send the edited preview. */
export const SendOnceRequest = z.object({
  previewId: Id,
  parts: z.array(SendOncePart).min(1).max(100),
});
export type SendOnceRequest = z.infer<typeof SendOnceRequest>;

/** Where one sent part stands: its tracked session (when one was created) and its status. */
export const SendOnceResultItem = z.object({
  partId: Id,
  projectId: Id.nullable(),
  projectName: z.string().nullable(),
  text: z.string(),
  title: z.string().nullable(),
  sessionId: Id.nullable(),
  /** `/sessions/<sessionId>` in the app when there is a session to open. */
  link: z.string().nullable(),
  status: SendOncePartStatus,
  /** Nothing will change any more: the part settled (done, skipped, unassigned). */
  done: z.boolean(),
  error: z.string().nullable(),
});
export type SendOnceResultItem = z.infer<typeof SendOnceResultItem>;

/** A part that got no project, reported back to the sender instead of started. */
export const SendOnceUnassigned = z.object({
  partId: Id,
  text: z.string(),
  reason: z.string().nullable(),
});
export type SendOnceUnassigned = z.infer<typeof SendOnceUnassigned>;

/** What sending a preview did. */
export const SendOnceResult = z.object({
  previewId: Id,
  /** The durable batch the parts are tracked under. */
  batchId: Id,
  items: z.array(SendOnceResultItem),
  unassigned: z.array(SendOnceUnassigned),
});
export type SendOnceResult = z.infer<typeof SendOnceResult>;

/**
 * A sent batch, durable across restarts: the parts with the sessions they started. The status
 * of each part is refreshed from its session when the batch is read.
 */
export const SendOnceBatch = z.object({
  id: Id,
  originalText: z.string(),
  /**
   * The project group a cross-project change was sent from (#34); absent on batches sent
   * before groups existed and on plain Send once batches.
   */
  groupId: Id.optional(),
  createdAt: Timestamp,
  items: z.array(SendOnceResultItem),
  unassigned: z.array(SendOnceUnassigned),
});
export type SendOnceBatch = z.infer<typeof SendOnceBatch>;

/** `GET /api/orchestration/orchestrator/send-once`: recent batches, newest first. */
export const SendOnceBatchesResponse = z.object({
  batches: z.array(SendOnceBatch),
});
export type SendOnceBatchesResponse = z.infer<typeof SendOnceBatchesResponse>;
