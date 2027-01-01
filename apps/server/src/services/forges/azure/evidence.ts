import type { IssueTracker, Project, Session } from "@codeden/contracts";
import type { ArtifactService } from "../../artifacts";
import { badRequest } from "../../errors";
import { type EvidenceSource, readEvidence } from "../../github/attach";
import { evidenceComment, isEvidenceImage } from "../../github/evidence";
import type { WorkspaceFs } from "../../workspace-fs/workspace-fs";
import { pullRequestWebUrl } from "./rows";
import type { AzureDevOpsService } from "./service";

export interface AzureEvidenceInput {
  target?: { kind: "pr" | "issue"; number: number };
  files?: EvidenceSource[];
  summary?: string;
  testOutput?: string;
}

export interface AzureEvidenceResult {
  target: { kind: "pr" | "issue"; number: number };
  commentUrl: string;
  commit: string | null;
  files: Array<{ name: string; url: string }>;
}

/**
 * `attach_evidence` for Azure DevOps: publish the files to the `codeden/evidence` branch
 * through the Git push API, then post one comment on the target pull request or work item.
 * The PAT only travels in the REST client's Authorization header.
 */
export async function attachAzureEvidence(deps: {
  azure: AzureDevOpsService;
  tracker: IssueTracker | null;
  project: Project;
  session: Session;
  artifacts: ArtifactService;
  input: AzureEvidenceInput;
  home?: string;
  remote?: WorkspaceFs;
}): Promise<AzureEvidenceResult> {
  const { session, input } = deps;
  const target =
    input.target ??
    (session.pr
      ? { kind: "pr" as const, number: session.pr.number }
      : session.issue
        ? { kind: "issue" as const, number: session.issue.number }
        : null);
  if (!target) {
    throw badRequest("This session has no pull request or issue yet; pass target", "no_target");
  }
  const files = await readEvidence(
    session,
    deps.artifacts,
    input.files ?? [],
    deps.home,
    deps.remote,
  );
  if (files.length === 0 && !input.summary && !input.testOutput) {
    throw badRequest("Pass files, a summary or test output");
  }
  const folder = `${target.kind}-${target.number}/${session.id}`;
  const published =
    files.length > 0
      ? await deps.azure.publishEvidenceFiles(
          deps.project,
          folder,
          files,
          `Evidence for ${target.kind === "pr" ? "PR" : "issue"} #${target.number} (session ${session.id})`,
        )
      : null;
  const body = evidenceComment({
    files: (published?.files ?? []).map((f) => ({
      name: f.name,
      path: f.path,
      url: f.url,
      isImage: isEvidenceImage(f.name),
      caption: f.caption,
    })),
    summary: input.summary,
    testOutput: input.testOutput,
    sessionLabel: session.title
      ? `CodeDen session ${session.title} (\`${session.id}\`)`
      : `CodeDen session \`${session.id}\``,
  });
  let commentUrl: string;
  if (target.kind === "pr") {
    const posted = await deps.azure.commentOnPullRequest(deps.project, target.number, body);
    commentUrl = posted.comment.url ?? pullRequestWebUrl(posted.repo, target.number);
  } else {
    if (!deps.tracker) {
      throw badRequest(
        `${deps.project.name} has no Azure DevOps work-item tracker`,
        "azure_unavailable",
      );
    }
    if (!deps.tracker.capabilities().comments) {
      throw badRequest("This tracker cannot comment on work items", "tracker_unsupported");
    }
    const posted = await deps.tracker.comment(target.number, body);
    commentUrl = posted.url;
  }
  return {
    target,
    commentUrl,
    commit: published?.commitSha ?? null,
    files: (published?.files ?? []).map((f) => ({ name: f.name, url: f.url })),
  };
}
