import type { FactoryItem } from "@codeden/contracts";
import { errorMessage } from "../errors";
import type { FactoryContext } from "./context";
import { trustedLabels, trustedLogins } from "./trust";

/**
 * Which of an issue's labels the factory may act on (§10.1, #649). Labels steer real choices —
 * who builds the work (`builderLabelRules`) and how a split is planned — and on a public
 * repository anyone can label an issue, templates included. So a label counts only when its
 * latest applier is trusted like a commenter (`comment-trust.ts`): write access, the account
 * CodeDen uses, or a trusted author (`trustedLabels` in `trust.ts`). Anything else is ignored
 * for routing and split planning, and the work proceeds unrouted. Fails closed: GitHub that
 * can't be read, or a label no application explains, means no trusted labels.
 */

/** The trusted labels currently on the item's issue (never a parent's, never a stranger's). */
export async function trustedIssueLabels(
  ctx: FactoryContext,
  item: Pick<FactoryItem, "projectId" | "issue">,
): Promise<string[]> {
  if (!item.issue) return [];
  return trustedLabelsOf(ctx, item.projectId, item.issue.number);
}

/** The trusted labels currently on one issue; empty when it has none or GitHub can't be read. */
export async function trustedLabelsOf(
  ctx: FactoryContext,
  projectId: string,
  issueNumber: number,
): Promise<string[]> {
  if (!ctx.github.isGithubProject(projectId)) return [];
  const current = ctx.github.issue(projectId, issueNumber)?.labels ?? [];
  if (current.length === 0) return [];
  try {
    const applications = await ctx.github.labelApplications(projectId, issueNumber);
    const trusted = trustedLogins(
      ctx.projects.get(projectId).factoryLimits,
      await ctx.github.viewerLogin().catch(() => null),
    );
    return trustedLabels(current, applications, trusted);
  } catch (error) {
    ctx.log?.(`factory: reading who labelled #${issueNumber}: ${errorMessage(error)}`);
    return [];
  }
}
