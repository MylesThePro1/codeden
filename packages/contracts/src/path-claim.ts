import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * A claim on a set of paths within a project, held by a session.
 *
 * - `sessionId`: the session that holds the claim
 * - `projectId`: the project the paths belong to
 * - `paths`: the array of path patterns the claim covers
 * - `at`: when the claim was created
 */
export const PathClaim = z.object({
  /** The session that holds this claim. */
  sessionId: Id,
  /** The project the paths belong to. */
  projectId: Id,
  /** The path patterns the claim covers. */
  paths: z.array(z.string().min(1)),
  /** When the claim was created. */
  at: Timestamp,
});
export type PathClaim = z.infer<typeof PathClaim>;

/**
 * A claim on a set of paths within a project, held by a session.
 * Used as a payload in the `path.claim` event.
 */
export const PathClaimEvent = z.object({
  type: z.literal("path.claim"),
  payload: PathClaim,
});
export type PathClaimEvent = z.infer<typeof PathClaimEvent>;