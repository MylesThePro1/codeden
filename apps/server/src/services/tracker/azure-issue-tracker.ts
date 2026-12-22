import {
  type AzureDevOpsRepo,
  type IssueTracker,
  noTrackerCapabilities,
  type Project,
  type TrackerAuthor,
  type TrackerCapabilities,
  type TrackerIssue,
  type TrackerIssueComment,
  type TrackerIssueDetails,
  type TrackerIssueRef,
  type TrackerIssueStatus,
} from "@codeden/contracts";
import { badRequest } from "../errors";
import {
  type AzureWorkItemCommentRaw,
  type AzureWorkItemRaw,
  type AzureWorkItemStateRaw,
  toIssue,
  workItemState,
  workItemTags,
  workItemType,
} from "../forges/azure/rows";
import type { AzureDevOpsService } from "../forges/azure/service";
import { toTrackerIssue } from "./issue-shape";

/** The work-item comments API is still a preview endpoint. */
const COMMENTS_API_VERSION = "7.1-preview.4";

type PatchOp = { op: "add"; path: string; value: unknown };

interface ConnectionDataRaw {
  authenticatedUser?: {
    providerDisplayName?: string;
    properties?: Record<string, { $value?: unknown }>;
  };
}

/**
 * The `IssueTracker` adapter over Azure DevOps work items, behind the seam (#180/#265): the
 * project's Azure remote comes from the read-only forge service, and work items are read and
 * written through the same REST client that carries the PAT. Capabilities are honest: tags,
 * comments and state reasons work; hierarchy, phases, dependencies and checklists are not
 * implemented here.
 */
export class AzureDevOpsIssueTracker implements IssueTracker {
  readonly projectId: string;

  constructor(
    private readonly azure: AzureDevOpsService,
    private readonly project: Project,
  ) {
    this.projectId = project.id;
  }

  capabilities(): TrackerCapabilities {
    return {
      ...noTrackerCapabilities(),
      labels: true,
      comments: true,
      stateReasons: true,
      // A pull request description links work items with `AB#12`, Azure's closing keyword.
      nativePrLinking: true,
    };
  }

  private async repo(): Promise<AzureDevOpsRepo> {
    const repo = await this.azure.repoForProject(this.project);
    if (!repo) {
      throw badRequest(
        `${this.project.name} has no Azure DevOps remote on origin`,
        "not_an_azure_project",
      );
    }
    return repo;
  }

  private workItemUrl(repo: AzureDevOpsRepo, number: number): string {
    return `${repo.baseUrl}/${encodeURIComponent(repo.project)}/_workitems/edit/${number}`;
  }

  private async workItem(repo: AzureDevOpsRepo, number: number): Promise<AzureWorkItemRaw> {
    return this.azure.client.get<AzureWorkItemRaw>(
      repo,
      `wit/workitems/${number}`,
      { $expand: "all" },
      "collection",
    );
  }

  private async comments(
    repo: AzureDevOpsRepo,
    number: number,
  ): Promise<AzureWorkItemCommentRaw[]> {
    const body = await this.azure.client.get<{ comments?: AzureWorkItemCommentRaw[] }>(
      repo,
      `wit/workItems/${number}/comments`,
      {},
      "collection",
      { apiVersion: COMMENTS_API_VERSION },
    );
    return body.comments ?? [];
  }

  private async states(repo: AzureDevOpsRepo, type: string): Promise<AzureWorkItemStateRaw[]> {
    const body = await this.azure.client.get<{ value?: AzureWorkItemStateRaw[] }>(
      repo,
      `wit/workitemtypes/${encodeURIComponent(type)}/states`,
    );
    return body.value ?? [];
  }

  private patch(repo: AzureDevOpsRepo, number: number, ops: PatchOp[]): Promise<AzureWorkItemRaw> {
    return this.azure.client.patch<AzureWorkItemRaw>(
      repo,
      `wit/workitems/${number}`,
      ops,
      {},
      "collection",
    );
  }

  async viewerLogin(): Promise<string | null> {
    const repo = await this.repo();
    const data = await this.azure.client.get<ConnectionDataRaw>(
      repo,
      "connectionData",
      {},
      "collection",
    );
    const user = data.authenticatedUser;
    return user?.providerDisplayName ?? accountName(user?.properties) ?? null;
  }

  async issueAuthor(number: number): Promise<TrackerAuthor> {
    const item = await this.workItem(await this.repo(), number);
    return { login: loginOf(item.fields?.["System.CreatedBy"]), association: null };
  }

  async commenters(number: number, opts: { pr: boolean }): Promise<TrackerAuthor[]> {
    // Azure pull request comments are thread comments, not work-item comments; the PR half
    // stays with the code host.
    if (opts.pr) return [];
    const repo = await this.repo();
    const comments = await this.comments(repo, number);
    return comments.map((c) => ({ login: loginOf(c.createdBy), association: null }));
  }

  async listIssues(
    opts: { state?: "open" | "closed" | "all"; labels?: string[]; limit?: number } = {},
  ): Promise<TrackerIssue[]> {
    const limit = opts.limit ?? 50;
    const state = opts.state ?? "open";
    const wanted = (opts.labels ?? []).map((l) => l.toLowerCase());
    // The forge read returns one changed-first page; filter it in place (WIQL tag filters are
    // process-specific) and ask for a full page so a label filter still has rows to match.
    const { issues } = await this.azure.workItems(this.project, {
      limit: Math.min(200, Math.max(limit, 50)),
    });
    return issues
      .map((issue) => toTrackerIssue(issue, "azure_devops", String(issue.number)))
      .filter((issue) => state === "all" || issue.state === state)
      .filter((issue) =>
        wanted.every((label) => issue.labels.some((l) => l.toLowerCase() === label)),
      )
      .slice(0, limit);
  }

  async getIssue(number: number): Promise<TrackerIssueDetails> {
    const repo = await this.repo();
    const raw = await this.workItem(repo, number);
    const issue = toIssue(raw, this.projectId, repo);
    if (!issue) throw new Error(`Azure DevOps returned no work item ${number}`);
    const comments = await this.comments(repo, number);
    return {
      ...toTrackerIssue(issue, "azure_devops", String(number)),
      recentComments: comments
        .map((c, index) => toComment(c, index, this.workItemUrl(repo, number)))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-20),
    };
  }

  async createIssue(req: {
    title: string;
    body: string;
    labels: string[];
  }): Promise<TrackerIssueRef> {
    const repo = await this.repo();
    const ops: PatchOp[] = [{ op: "add", path: "/fields/System.Title", value: req.title }];
    if (req.body) ops.push({ op: "add", path: "/fields/System.Description", value: req.body });
    if (req.labels.length > 0) {
      ops.push({ op: "add", path: "/fields/System.Tags", value: req.labels.join("; ") });
    }
    const raw = await this.azure.client.post<AzureWorkItemRaw>(
      repo,
      "wit/workitems/$Task",
      ops,
      {},
      "project",
      { contentType: "application/json-patch+json" },
    );
    const number = raw.id;
    if (!number) throw new Error("Azure DevOps created a work item with no id");
    return {
      key: `#${number}`,
      number,
      url: raw._links?.html?.href ?? this.workItemUrl(repo, number),
      title: req.title,
    };
  }

  async comment(number: number, body: string): Promise<{ id: string; url: string }> {
    const repo = await this.repo();
    const raw = await this.azure.client.post<AzureWorkItemCommentRaw>(
      repo,
      `wit/workItems/${number}/comments`,
      { text: body },
      {},
      "collection",
      { apiVersion: COMMENTS_API_VERSION },
    );
    const id = String(raw.id ?? "");
    return {
      id,
      url: raw._links?.self?.href ?? raw.url ?? `${this.workItemUrl(repo, number)}#comment-${id}`,
    };
  }

  async setLabels(number: number, change: { add: string[]; remove: string[] }): Promise<void> {
    const repo = await this.repo();
    const item = await this.workItem(repo, number);
    const current = workItemTags(item);
    const removed = new Set(change.remove.map((l) => l.toLowerCase()));
    const next = current.filter((l) => !removed.has(l.toLowerCase()));
    for (const label of change.add) {
      if (!next.some((l) => l.toLowerCase() === label.toLowerCase())) next.push(label);
    }
    if (next.join("; ") === current.join("; ")) return;
    await this.patch(repo, number, [
      { op: "add", path: "/fields/System.Tags", value: next.join("; ") },
    ]);
  }

  async setStatus(number: number, status: TrackerIssueStatus): Promise<void> {
    const repo = await this.repo();
    const item = await this.workItem(repo, number);
    const states = await this.states(repo, workItemType(item));
    const byCategory = (category: string) => states.find((s) => s.category === category)?.name;
    const next =
      (status === "started"
        ? (byCategory("InProgress") ?? byCategory("Proposed"))
        : status === "completed"
          ? (byCategory("Completed") ?? byCategory("Resolved"))
          : (byCategory("Removed") ?? byCategory("Completed"))) ??
      (status === "started" ? "Active" : status === "completed" ? "Closed" : "Removed");
    if (workItemState(item) === next.toLowerCase()) return;
    await this.patch(repo, number, [{ op: "add", path: "/fields/System.State", value: next }]);
  }

  issueUrl(ref: Pick<TrackerIssueRef, "url">): string {
    return ref.url;
  }

  closingKeywordFor(number: number): string {
    return `Fixes AB#${number}`;
  }

  parseClosingRefs(body: string): number[] {
    const found = new Set<number>();
    for (const match of body.matchAll(/\b(?:AB)?#(\d+)\b/gi)) {
      const number = Number(match[1]);
      if (Number.isInteger(number) && number > 0) found.add(number);
    }
    return [...found];
  }
}

function accountName(properties: Record<string, { $value?: unknown }> | undefined): string | null {
  const account = properties?.Account;
  return typeof account?.$value === "string" ? account.$value : null;
}

/** The person's name as Azure shows it, the same on authors, comments and the viewer. */
function loginOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (value && typeof value === "object") {
    const person = value as { displayName?: unknown; uniqueName?: unknown };
    const name = person.displayName ?? person.uniqueName;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return null;
}

function toComment(
  raw: AzureWorkItemCommentRaw,
  index: number,
  workItemUrl: string,
): TrackerIssueComment {
  const id = raw.id ?? index + 1;
  return {
    id,
    author: loginOf(raw.createdBy),
    body: raw.text ?? "",
    createdAt: raw.createdDate ?? new Date(0).toISOString(),
    url: raw._links?.self?.href ?? raw.url ?? `${workItemUrl}#comment-${id}`,
  };
}
