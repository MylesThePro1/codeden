import { ServiceError } from "../errors";

/**
 * Whether a merge attempt failed because the pull request conflicts with its base, so the
 * conflict repair is what it needs: GitHub's 409 (`github_conflict`: the head moved or the
 * merge commit cannot be created cleanly) or its 405 "not mergeable" answer that names
 * conflicts. A rate limit, a 5xx, a missing review or a required check is not a conflict.
 */
export function mergeConflicted(error: unknown): boolean {
  if (!(error instanceof ServiceError)) return false;
  if (error.code === "github_conflict") return true;
  return error.code === "github_not_allowed" && /conflict/i.test(error.message);
}
