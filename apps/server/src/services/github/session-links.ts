import type { Session } from "@codeden/contracts";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { sessions } from "../../db/schema";

/** What the syncs need of a session to link its pull request and pace the polling. */
export type SessionLink = Pick<Session, "id" | "status" | "branch" | "pr" | "createdAt">;

/**
 * Every session of the project, only the columns that link it to a PR: decoding whole sessions
 * on each poll blocked the server.
 */
export function sessionLinks(db: Db, projectId: string): SessionLink[] {
  return db
    .select({
      id: sessions.id,
      status: sessions.status,
      branch: sessions.branch,
      pr: sessions.pr,
      createdAt: sessions.createdAt,
    })
    .from(sessions)
    .where(eq(sessions.projectId, projectId))
    .all() as SessionLink[];
}

/** The newest session on the PR's head branch, or already linked to its number. */
export function sessionOfPr(
  links: readonly SessionLink[],
  branch: string | undefined,
  number: number,
): string | null {
  const owner = links
    .filter((s) => s.branch === branch || s.pr?.number === number)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return owner?.id ?? null;
}

/** Branches of these sessions (to link PRs opened on them). */
export function branchesOf(links: readonly SessionLink[]): Set<string> {
  return new Set(links.flatMap((s) => (s.branch ? [s.branch] : [])));
}
