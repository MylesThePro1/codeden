import { type AzureDevOpsRepo, Project, parseAzureDevOpsRemote } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "../src/services/exec";
import {
  AzureNotConnectedError,
  AzureRateLimitError,
  azureApiUrl,
} from "../src/services/forges/azure/client";
import { AzureDevOpsService } from "../src/services/forges/azure/service";
import { MemorySecretStore } from "../src/services/secrets";

const ts = "2026-12-16T09:00:00.000Z";
const PAT = "azure-pat-secret-value";
const ORIGIN = "https://dev.azure.com/acme/Widgets/_git/widgets";

const project = Project.parse({
  kind: "local",
  id: "p-az",
  name: "Widgets",
  slug: "widgets",
  path: "C:/work/widgets",
  defaultBranch: "main",
  defaultProvider: null,
  autonomy: null,
  timezone: null,
  createdAt: ts,
  updatedAt: ts,
  archivedAt: null,
});

const ok = (stdout: string): ExecResult => ({
  code: 0,
  stdout,
  stderr: "",
  notFound: false,
  timedOut: false,
  path: null,
});

const execWith =
  (origin: string | null): Exec =>
  async (command, args) =>
    command === "git" && args.includes("remote") && origin
      ? ok(`${origin}\n`)
      : {
          code: 128,
          stdout: "",
          stderr: "no remote",
          notFound: false,
          timedOut: false,
          path: null,
        };

interface Call {
  url: string;
  method: string;
  authorization: string | null;
}

/** A fake Azure DevOps: routes by URL fragment, records every call. */
function fakeAzure(routes: Record<string, unknown | ((url: string) => unknown)>, status = 200) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? "GET", authorization: headers.get("authorization") });
    const key = Object.keys(routes).find((fragment) => url.includes(fragment));
    const route = key ? routes[key] : undefined;
    const body = typeof route === "function" ? route(url) : route;
    if (status !== 200) {
      return new Response(JSON.stringify({ message: "nope" }), {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify(body ?? {}), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

function service(
  opts: { origin?: string | null; azure?: ReturnType<typeof fakeAzure>; pat?: string | null } = {},
) {
  const secrets = new MemorySecretStore();
  if (opts.pat !== null) void secrets.set("azure.token", opts.pat ?? PAT);
  const azure = opts.azure ?? fakeAzure({});
  return {
    service: new AzureDevOpsService({
      secrets,
      exec: execWith(opts.origin === undefined ? ORIGIN : opts.origin),
      fetch: azure.fetch,
    }),
    azure,
    secrets,
  };
}

describe("Azure DevOps remote detection", () => {
  it("reads the Azure remote from origin, and nothing from another host", async () => {
    expect(await service().service.repoForProject(project)).toMatchObject({
      organization: "acme",
      project: "Widgets",
      repo: "widgets",
      baseUrl: "https://dev.azure.com/acme",
    });
    expect(
      await service({ origin: "https://github.com/acme/widgets" }).service.repoForProject(project),
    ).toBeNull();
    expect(await service({ origin: null }).service.repoForProject(project)).toBeNull();
  });

  it("builds project and collection API URLs for cloud and on-prem", () => {
    const cloud = parseAzureDevOpsRemote(ORIGIN) as AzureDevOpsRepo;
    expect(azureApiUrl(cloud, "git/repositories")).toBe(
      "https://dev.azure.com/acme/Widgets/_apis/git/repositories?api-version=7.1",
    );
    expect(azureApiUrl(cloud, "wit/wiql", {}, "collection")).toBe(
      "https://dev.azure.com/acme/_apis/wit/wiql?api-version=7.1",
    );
    const onPrem = parseAzureDevOpsRemote(
      "https://ado.acme.internal/tfs/DefaultCollection/Widgets/_git/widgets",
    ) as AzureDevOpsRepo;
    expect(azureApiUrl(onPrem, "build/builds", { $top: "5" })).toBe(
      "https://ado.acme.internal/tfs/DefaultCollection/Widgets/_apis/build/builds?api-version=7.1&%24top=5",
    );
  });
});

describe("Azure DevOps auth and errors", () => {
  it("sends the PAT as Basic auth and never in the URL or a response", async () => {
    const azure = fakeAzure({ pullrequests: { value: [] }, "build/builds": { value: [] } });
    const { service: svc } = service({ azure });
    await svc.pullRequests(project);
    expect(azure.calls).toHaveLength(2);
    for (const call of azure.calls) {
      expect(call.url).not.toContain(PAT);
      const decoded = Buffer.from(
        (call.authorization ?? "").replace("Basic ", ""),
        "base64",
      ).toString();
      expect(decoded).toBe(`:${PAT}`);
    }
  });

  it("refuses without a PAT, and after Azure rejects one", async () => {
    const none = service({ pat: null });
    await expect(none.service.connection()).resolves.toMatchObject({ configured: false });
    await expect(none.service.pullRequests(project)).rejects.toMatchObject({
      code: "azure_not_connected",
    });

    const rejected = service({ azure: fakeAzure({}, 401) });
    await expect(rejected.service.pullRequests(project)).rejects.toBeInstanceOf(
      AzureNotConnectedError,
    );
    // The rejected PAT is forgotten: a fresh one in the keychain is picked up next time.
    await rejected.secrets.set("azure.token", "new-pat");
    const azure = fakeAzure({ pullrequests: { value: [] }, "build/builds": { value: [] } });
    const retried = new AzureDevOpsService({
      secrets: rejected.secrets,
      exec: execWith(ORIGIN),
      fetch: azure.fetch,
    });
    await expect(retried.pullRequests(project)).resolves.toMatchObject({ prs: [] });
  });

  it("maps a Retry-After to a rate limit error", async () => {
    const fakeFetch = (async () =>
      new Response("", { status: 429, headers: { "retry-after": "30" } })) as typeof fetch;
    const svc = new AzureDevOpsService({
      secrets: memoryWithPat(),
      exec: execWith(ORIGIN),
      fetch: fakeFetch,
    });
    await expect(svc.pullRequests(project)).rejects.toBeInstanceOf(AzureRateLimitError);
  });
});

function memoryWithPat(): MemorySecretStore {
  const secrets = new MemorySecretStore();
  void secrets.set("azure.token", PAT);
  return secrets;
}

describe("Azure DevOps read mapping", () => {
  const prRaw = {
    pullRequestId: 7,
    title: "Add retry",
    status: "active",
    isDraft: false,
    createdBy: { displayName: "Ada" },
    creationDate: ts,
    sourceRefName: "refs/heads/feature/retry",
    targetRefName: "refs/heads/main",
    mergeStatus: "succeeded",
    lastMergeSourceCommit: { commitId: "abc123" },
    reviewers: [{ displayName: "Bob", uniqueName: "bob", vote: 10 }],
    _links: { web: { href: "https://dev.azure.com/acme/Widgets/_git/widgets/pullrequest/7" } },
  };
  const buildRaw = {
    id: 3,
    status: "completed",
    result: "failed",
    definition: { name: "CI" },
    sourceBranch: "refs/heads/feature/retry",
    startTime: ts,
    finishTime: ts,
    _links: { web: { href: "https://dev.azure.com/acme/Widgets/_build/results?buildId=3" } },
  };
  const itemRaw = {
    id: 12,
    fields: {
      "System.Title": "Login is slow",
      "System.State": "Active",
      "System.Tags": "bug; perf",
      "System.CreatedBy": { displayName: "Ada" },
      "System.CreatedDate": ts,
      "System.ChangedDate": ts,
      "System.Description": "<p>slow</p>",
    },
    _links: { html: { href: "https://dev.azure.com/acme/Widgets/_workitems/edit/12" } },
  };

  it("maps PRs with builds as checks, and work items as issues", async () => {
    const azure = fakeAzure({
      pullrequests: { value: [prRaw] },
      "build/builds": { value: [buildRaw] },
      "wit/wiql": { workItems: [{ id: 12 }] },
      "wit/workitems": { value: [itemRaw] },
    });
    const { service: svc } = service({ azure });
    const { prs } = await svc.pullRequests(project);
    expect(prs).toHaveLength(1);
    expect(prs[0]).toMatchObject({
      id: "p-az:7",
      number: 7,
      state: "open",
      headBranch: "feature/retry",
      baseBranch: "main",
      headSha: "abc123",
      reviewDecision: "approved",
      mergeable: "mergeable",
      checks: { state: "failure", total: 1, failed: 1, pending: 0 },
    });
    expect(prs[0]?.checks.checks[0]).toMatchObject({ name: "CI", conclusion: "failure" });

    const { issues } = await svc.workItems(project);
    expect(issues[0]).toMatchObject({
      projectId: "p-az",
      number: 12,
      title: "Login is slow",
      state: "open",
      labels: ["bug", "perf"],
      author: "Ada",
    });
  });

  it("maps completed and abandoned PRs to merged and closed", async () => {
    const azure = fakeAzure({
      pullrequests: {
        value: [
          { ...prRaw, pullRequestId: 8, status: "completed", closedDate: ts },
          { ...prRaw, pullRequestId: 9, status: "abandoned", closedDate: ts },
        ],
      },
      "build/builds": { value: [] },
    });
    const { service: svc } = service({ azure });
    const { prs } = await svc.pullRequests(project, { state: "closed" });
    expect(prs.map((p) => [p.number, p.state])).toEqual([
      [8, "merged"],
      [9, "closed"],
    ]);
  });
});
