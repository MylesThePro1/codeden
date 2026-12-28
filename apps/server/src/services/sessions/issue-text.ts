import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { githubIssues } from "../../db/schema";
import type { IssueText } from "../path-claims";

/** Issue title and body stored by the forge projection, for path inference at session start. */
export function issueTextFromDb(db: Db): IssueText {
  return (projectId, issueNumber) => {
    const row = db
      .select({ title: githubIssues.title, body: githubIssues.body })
      .from(githubIssues)
      .where(and(eq(githubIssues.projectId, projectId), eq(githubIssues.number, issueNumber)))
      .get();
    return row ? `${row.title}\n${row.body ?? ""}` : undefined;
  };
}
