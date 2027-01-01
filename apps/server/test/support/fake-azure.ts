import type { Exec, ExecResult } from "../../src/services/exec";
import type {
  AzurePullRequestChangeEntryRaw,
  AzurePullRequestRaw,
  AzurePullRequestThreadRaw,
  AzureWorkItemCommentRaw,
  AzureWorkItemRaw,
  AzureWorkItemStateRaw,
} from "../../src/services/forges/azure/rows";

/** One request the fake Azure DevOps received, for auth and shape assertions. */
export interface AzureCall {
  url: string;
  method: string;
  authorization: string | null;
  contentType: string | null;
  body: string | null;
}

export const AZURE_PAT = "azure-pat-secret-value";
export const AZURE_ORIGIN = "https://dev.azure.com/acme/Widgets/_git/widgets";
export const AZURE_VIEWER = "Ada Lovelace";

const ok = (stdout: string): ExecResult => ({
  code: 0,
  stdout,
  stderr: "",
  notFound: false,
  timedOut: false,
  path: null,
});

/**
 * `git remote get-url origin` for the fake projects: a string answers every folder, a
 * function answers per folder path (null: no remote).
 */
export function azureExec(origin: string | null | ((cwd: string) => string | null)): Exec {
  return async (command, args, opts) => {
    if (command !== "git" || !args.includes("remote")) {
      return { ...ok(""), code: 128, stderr: "not a git command" };
    }
    const cwd = args[args.indexOf("-C") + 1] ?? opts?.cwd ?? "";
    const url = typeof origin === "function" ? origin(cwd) : origin;
    return url ? ok(`${url}\n`) : { ...ok(""), code: 128, stderr: "no remote" };
  };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const DEFAULT_STATES: AzureWorkItemStateRaw[] = [
  { name: "New", category: "Proposed" },
  { name: "Active", category: "InProgress" },
  { name: "Resolved", category: "Resolved" },
  { name: "Closed", category: "Completed" },
  { name: "Removed", category: "Removed" },
];

/**
 * A small stateful Azure DevOps: work items, comments, states, pull requests and their
 * discussion threads behind the REST paths the service uses. It records every call so a test
 * can check the PAT never leaves the Authorization header.
 */
export function fakeAzure(
  opts: {
    viewer?: string;
    states?: AzureWorkItemStateRaw[];
    pullRequests?: AzurePullRequestRaw[];
    changes?: Record<number, AzurePullRequestChangeEntryRaw[]>;
  } = {},
) {
  const viewer = opts.viewer ?? AZURE_VIEWER;
  const items = new Map<number, AzureWorkItemRaw>();
  const comments = new Map<number, AzureWorkItemCommentRaw[]>();
  const pullRequests = new Map<number, AzurePullRequestRaw>();
  for (const pr of opts.pullRequests ?? []) {
    if (pr.pullRequestId) pullRequests.set(pr.pullRequestId, { ...pr });
  }
  const prThreads = new Map<number, AzurePullRequestThreadRaw[]>();
  const prChanges = new Map<number, AzurePullRequestChangeEntryRaw[]>(
    Object.entries(opts.changes ?? {}).map(([id, entries]) => [Number(id), entries]),
  );
  const refs = new Map<string, string>();
  const branchFiles = new Map<string, Map<string, string>>();
  const pushes: Array<{
    refUpdates?: Array<{ name?: string; oldObjectId?: string }>;
    commits?: Array<{
      comment?: string;
      changes?: Array<{
        changeType?: string;
        item?: { path?: string };
        newContent?: { content?: string; contentType?: string };
      }>;
    }>;
  }> = [];
  const calls: AzureCall[] = [];
  let nextItem = 100;
  let nextComment = 1;
  let nextPr = Math.max(0, ...pullRequests.keys()) + 1;
  let nextThread = 1;
  let nextPrComment = 1;
  let nextCommit = 1;
  const zero = "0".repeat(40);
  const now = () => new Date().toISOString();

  const itemUrl = (id: number) => `https://dev.azure.com/acme/Widgets/_workitems/edit/${id}`;

  const apply = (item: AzureWorkItemRaw, ops: Array<{ path?: string; value?: unknown }>) => {
    item.fields ??= {};
    for (const op of ops) {
      const field = op.path?.replace(/^\/fields\//, "");
      if (field) item.fields[field] = op.value;
    }
    item.fields["System.ChangedDate"] = now();
  };

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({
      url,
      method,
      authorization: headers.get("authorization"),
      contentType: headers.get("content-type"),
      body,
    });

    if (/_apis\/connectionData/i.test(url)) {
      return json({ authenticatedUser: { providerDisplayName: viewer } });
    }
    if (/_apis\/wit\/wiql/i.test(url)) {
      return json({ workItems: [...items.keys()].map((id) => ({ id })) });
    }
    if (/_apis\/wit\/workitems\/\$task/i.test(url)) {
      const id = nextItem++;
      const item: AzureWorkItemRaw = {
        id,
        fields: {
          "System.Title": "Work item",
          "System.State": "New",
          "System.WorkItemType": "Task",
          "System.CreatedBy": { displayName: viewer },
          "System.CreatedDate": now(),
          "System.ChangedDate": now(),
        },
        _links: { html: { href: itemUrl(id) } },
      };
      apply(item, JSON.parse(body ?? "[]") as Array<{ path?: string; value?: unknown }>);
      items.set(id, item);
      return json(item);
    }
    const states = /_apis\/wit\/workitemtypes\/([^/?]+)\/states/i.exec(url);
    if (states) {
      return json({ value: opts.states ?? DEFAULT_STATES });
    }
    const comment = /_apis\/wit\/workitems\/(\d+)\/comments/i.exec(url);
    if (comment) {
      const id = Number(comment[1]);
      if (!items.has(id)) return json({ message: "not found" }, 404);
      const list = comments.get(id) ?? [];
      if (method === "POST") {
        const commentId = nextComment++;
        const made: AzureWorkItemCommentRaw = {
          id: commentId,
          text: (JSON.parse(body ?? "{}") as { text?: string }).text ?? "",
          createdBy: { displayName: viewer },
          createdDate: now(),
          _links: {
            self: { href: `${itemUrl(id)}#comment-${commentId}` },
          },
        };
        list.push(made);
        comments.set(id, list);
        return json(made);
      }
      return json({ comments: list, count: list.length });
    }
    const list = /_apis\/wit\/workitems(?:\?|$)/i.exec(url);
    if (list) {
      const ids = (new URL(url).searchParams.get("ids") ?? "")
        .split(",")
        .map(Number)
        .filter((id) => items.has(id));
      return json({ value: ids.map((id) => items.get(id)) });
    }
    const one = /_apis\/wit\/workitems\/(\d+)(?:[/?]|$)/i.exec(url);
    if (one) {
      const id = Number(one[1]);
      const item = items.get(id);
      if (!item) return json({ message: "not found" }, 404);
      if (method === "PATCH") {
        apply(item, JSON.parse(body ?? "[]") as Array<{ path?: string; value?: unknown }>);
      }
      return json(item);
    }
    const prIterationChanges =
      /_apis\/git\/repositories\/([^/?]+)\/pullrequests\/(\d+)\/iterations\/(\d+)\/changes/i.exec(
        url,
      );
    if (prIterationChanges) {
      const id = Number(prIterationChanges[2]);
      if (!pullRequests.has(id)) return json({ message: "not found" }, 404);
      return json({ changeEntries: prChanges.get(id) ?? [] });
    }
    const prIterations =
      /_apis\/git\/repositories\/([^/?]+)\/pullrequests\/(\d+)\/iterations(?:\?|$)/i.exec(url);
    if (prIterations) {
      const id = Number(prIterations[2]);
      if (!pullRequests.has(id)) return json({ message: "not found" }, 404);
      return json({ value: [{ id: 1 }] });
    }
    const refsRoute = /_apis\/git\/repositories\/([^/?]+)\/refs(?:\?|$)/i.exec(url);
    if (refsRoute) {
      const wanted = new URL(url).searchParams.get("filter");
      const prefix = wanted ? `refs/heads/${wanted}` : null;
      const value = [...refs.entries()]
        .filter(([name]) => !prefix || name === prefix)
        .map(([name, objectId]) => ({ name, objectId }));
      return json({ value });
    }
    const itemsRoute = /_apis\/git\/repositories\/([^/?]+)\/items(?:\?|$)/i.exec(url);
    if (itemsRoute) {
      const params = new URL(url).searchParams;
      const scope = (params.get("scopePath") ?? "").replace(/\/+$/, "");
      const version = params.get("versionDescriptor.version") ?? "";
      const branch = version.startsWith("heads/")
        ? `refs/${version}`
        : refs.has(`refs/heads/${version}`)
          ? `refs/heads/${version}`
          : version;
      const files = branchFiles.get(branch) ?? new Map<string, string>();
      const value = [...files.keys()]
        .filter((path) => !scope || path === scope || path.startsWith(`${scope}/`))
        .map((path) => ({ path, isFolder: false }));
      return json({ value });
    }
    const pushesRoute = /_apis\/git\/repositories\/([^/?]+)\/pushes(?:\?|$)/i.exec(url);
    if (pushesRoute && method === "POST") {
      const input = JSON.parse(body ?? "{}") as (typeof pushes)[number];
      const refUpdate = input.refUpdates?.[0];
      if (!refUpdate?.name) return json({ message: "refUpdates is required" }, 400);
      const current = refs.get(refUpdate.name) ?? zero;
      if (current !== (refUpdate.oldObjectId ?? zero)) {
        return json({ message: "stale oldObjectId" }, 409);
      }
      const files = branchFiles.get(refUpdate.name) ?? new Map<string, string>();
      for (const commit of input.commits ?? []) {
        for (const change of commit.changes ?? []) {
          const path = change.item?.path;
          if (!path) continue;
          if (change.changeType === "delete") files.delete(path);
          else if (change.changeType === "add" && files.has(path)) {
            return json({ message: "path already exists" }, 409);
          } else if (change.changeType === "edit" && !files.has(path)) {
            return json({ message: "path does not exist" }, 400);
          } else {
            const content = change.newContent?.content ?? "";
            const decoded =
              change.newContent?.contentType === "base64encoded"
                ? Buffer.from(content, "base64").toString("utf8")
                : content;
            files.set(path, decoded);
          }
        }
      }
      branchFiles.set(refUpdate.name, files);
      const commitId = `evidence-${nextCommit++}`;
      refs.set(refUpdate.name, commitId);
      pushes.push(input);
      return json(
        { commits: [{ commitId }], refUpdates: [{ name: refUpdate.name, newObjectId: commitId }] },
        201,
      );
    }
    const prThread = /_apis\/git\/repositories\/([^/?]+)\/pullrequests\/(\d+)\/threads/i.exec(url);
    if (prThread) {
      const id = Number(prThread[2]);
      if (!pullRequests.has(id)) return json({ message: "not found" }, 404);
      const threads = prThreads.get(id) ?? [];
      if (method === "POST") {
        const input = JSON.parse(body ?? "{}") as {
          comments?: Array<{ parentCommentId?: number; content?: string; commentType?: number }>;
        };
        const first = input.comments?.[0];
        if (
          !first ||
          first.parentCommentId !== 0 ||
          first.commentType !== 1 ||
          typeof first.content !== "string"
        ) {
          return json({ message: "invalid text comment" }, 400);
        }
        const threadId = nextThread++;
        const commentId = nextPrComment++;
        const made: AzurePullRequestThreadRaw = {
          id: threadId,
          status: "active",
          comments: [
            {
              id: commentId,
              parentCommentId: 0,
              content: input.comments?.[0]?.content ?? "",
              author: { displayName: viewer },
              publishedDate: now(),
              lastUpdatedDate: now(),
              _links: {
                self: {
                  href: `https://dev.azure.com/acme/Widgets/_git/widgets/pullrequest/${id}?discussionId=${threadId}`,
                },
              },
            },
          ],
        };
        threads.push(made);
        prThreads.set(id, threads);
        return json(made, 201);
      }
      return json({ value: threads, count: threads.length });
    }
    const prCommits = /_apis\/git\/repositories\/([^/?]+)\/pullrequests\/(\d+)\/commits/i.exec(url);
    if (prCommits) {
      const pr = pullRequests.get(Number(prCommits[2]));
      return pr ? json({ value: pr.commits ?? [] }) : json({ message: "not found" }, 404);
    }
    const prOne = /_apis\/git\/repositories\/([^/?]+)\/pullrequests\/(\d+)(?:[/?]|$)/i.exec(url);
    if (prOne) {
      const id = Number(prOne[2]);
      const pr = pullRequests.get(id);
      if (!pr) return json({ message: "not found" }, 404);
      if (method === "PATCH") {
        const patch = JSON.parse(body ?? "{}") as {
          status?: string;
          title?: string;
          description?: string;
          isDraft?: boolean;
          lastMergeSourceCommit?: { commitId?: string };
        };
        if (patch.status === "completed") {
          if (
            !patch.lastMergeSourceCommit?.commitId ||
            patch.lastMergeSourceCommit.commitId !== pr.lastMergeSourceCommit?.commitId
          ) {
            return json({ message: "lastMergeSourceCommit is required" }, 400);
          }
          pr.closedDate = now();
          pr.mergeStatus = "succeeded";
        }
        if (patch.status) pr.status = patch.status;
        if (patch.lastMergeSourceCommit) pr.lastMergeSourceCommit = patch.lastMergeSourceCommit;
        if (patch.title !== undefined) pr.title = patch.title;
        if (patch.description !== undefined) pr.description = patch.description;
        if (patch.isDraft !== undefined) pr.isDraft = patch.isDraft;
      }
      return json(pr);
    }
    const prList = /_apis\/git\/repositories\/([^/?]+)\/pullrequests(?:\?|$)/i.exec(url);
    if (prList) {
      if (method === "POST") {
        const input = JSON.parse(body ?? "{}") as {
          title?: string;
          description?: string;
          sourceRefName?: string;
          targetRefName?: string;
          isDraft?: boolean;
        };
        const id = nextPr++;
        const pr: AzurePullRequestRaw = {
          pullRequestId: id,
          title: input.title ?? `Pull request ${id}`,
          description: input.description ?? "",
          status: "active",
          isDraft: input.isDraft ?? false,
          createdBy: { displayName: viewer },
          creationDate: now(),
          sourceRefName: input.sourceRefName,
          targetRefName: input.targetRefName,
          mergeStatus: "succeeded",
          lastMergeSourceCommit: { commitId: `source-${id}` },
          _links: {
            web: {
              href: `https://dev.azure.com/acme/Widgets/_git/widgets/pullrequest/${id}`,
            },
          },
        };
        pullRequests.set(id, pr);
        return json(pr, 201);
      }
      const wanted = new URL(url).searchParams.get("searchCriteria.status");
      const list = [...pullRequests.values()].filter(
        (pr) => wanted !== "active" || (pr.status ?? "active") === "active",
      );
      return json({ value: list });
    }
    return json({ value: [] });
  }) as typeof fetch;

  return {
    fetch: fetchImpl as typeof fetch,
    calls,
    items,
    comments,
    pullRequests,
    prThreads,
    prChanges,
    refs,
    branchFiles,
    pushes,
  };
}
