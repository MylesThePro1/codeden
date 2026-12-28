import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { GiteaForges } from "../src/services/gitea/forges";
import { GithubAuth } from "../src/services/github/auth";
import { GithubClient } from "../src/services/github/client";
import { GithubStore } from "../src/services/github/store";
import { GithubSync } from "../src/services/github/sync";
import { MemorySecretStore } from "../src/services/secrets";
import { fakeGitea, fakeTea, SERVER } from "./support/fake-gitea";
import { removeTree } from "./support/remove-tree";

/**
 * Gitea read sync end to end (§9 Forges): a project on a Gitea server polls through the forge
 * seam into the same events and projections GitHub uses, without a real server.
 */

const ts = "2026-11-07T10:00:00.000Z";
const P = "p-gitea";

interface Env {
  dir: string;
  db: Database;
  store: EventStore;
  data: GithubStore;
  gitea: ReturnType<typeof fakeGitea>;
  sync: GithubSync;
  project: Project;
}

let env: Env | null = null;

function createEnv(): Env {
  const dir = mkdtempSync(join(tmpdir(), "codeden-gitea-sync-"));
  const db = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(db.db);
  const data = new GithubStore(db.db);
  const gitea = fakeGitea();
  const tea = fakeTea();
  const forges = new GiteaForges({ exec: tea.exec, fetch: gitea.fetch });
  const client = new GithubClient({
    auth: new GithubAuth({ exec: tea.exec, secrets: new MemorySecretStore() }),
  });
  const project: Project = {
    id: P,
    kind: "github",
    name: "app",
    slug: "app",
    path: dir,
    isGitRepo: true,
    defaultBranch: "main",
    defaultProvider: null,
    defaultModel: null,
    defaultEffort: null,
    autonomy: null,
    autonomyMode: "assisted",
    visionPath: ".codeden/VISION.md",
    factoryLimits: {} as Project["factoryLimits"],
    groupSharing: { skills: false, memory: false },
    killSwitch: false,
    timezone: null,
    agentCiEnv: true,
    queueOnOverlap: false,
    blockTrainingModels: true,
    execution: { backend: "local" },
    pinned: false,
    sortOrder: 0,
    createdAt: ts,
    updatedAt: ts,
    archivedAt: null,
    github: {
      owner: "acme",
      repo: "app",
      remoteUrl: `${SERVER}/acme/app.git`,
      defaultBranch: "main",
      forge: "gitea",
      serverUrl: SERVER,
    },
  };
  store.append([{ type: "project.created", sessionId: null, payload: { project } }]);
  const sync = new GithubSync({
    client,
    forge: { client, gitea: forges },
    store: data,
    db: db.db,
    events: store,
    projects: () => [project],
  });
  return { dir, db, store, data, gitea, sync, project };
}

afterEach(async () => {
  if (!env) return;
  env.db.close();
  await removeTree(env.dir);
  env = null;
});

describe("gitea sync", () => {
  it("imports issues, PRs and commit statuses into the projections, then follows updates", async () => {
    env = createEnv();
    const { gitea, sync } = env;
    const issue = {
      number: 1,
      title: "Bug",
      state: "open",
      html_url: `${SERVER}/acme/app/issues/1`,
      labels: [{ name: "bug" }],
      user: { login: "ana" },
      comments: 0,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      closed_at: null,
    };
    const pullIssue = {
      ...issue,
      number: 7,
      title: "Fix",
      html_url: `${SERVER}/acme/app/pulls/7`,
      labels: [],
      pull_request: { merged: false },
    };
    let listed = [issue, pullIssue];
    gitea.on("GET", "/repos/acme/app/issues", (req) => ({
      body: req.url.searchParams.get("state") === "closed" ? [] : listed,
    }));
    gitea.on("GET", "/user", { body: { login: "ana" } });
    gitea.on("GET", "/repos/acme/app/pulls/7", {
      body: {
        number: 7,
        title: "Fix",
        body: "Fixes #1",
        state: "open",
        merged: false,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
        html_url: `${SERVER}/acme/app/pulls/7`,
        user: { login: "ana" },
        mergeable: true,
        head: { ref: "codeden/fix", sha: "sha7", repo: { full_name: "acme/app" } },
        base: { ref: "main" },
      },
    });
    gitea.on("GET", "/repos/acme/app/pulls/7/reviews", { body: [] });
    gitea.on("GET", "/repos/acme/app/pulls/7/commits", {
      body: [{ sha: "sha7", commit: { message: "Fix" } }],
    });
    gitea.on("GET", "/repos/acme/app/commits/sha7/status", {
      body: {
        state: "success",
        statuses: [{ context: "ci", status: "success", target_url: "https://ci/1" }],
      },
    });

    await sync.syncProject(P);
    expect(env.store.listAfter(0, 10_000).some((e) => e.type === "github.synced")).toBe(true);
    expect(env.data.issues(P, "all")).toMatchObject([{ number: 1, title: "Bug", labels: ["bug"] }]);
    expect(env.data.prs(P, "open")[0]).toMatchObject({
      number: 7,
      headBranch: "codeden/fix",
      headSha: "sha7",
      linkedIssues: [1],
      checks: { state: "success", total: 1, passed: 1 },
    });

    // The issue is edited on the server: the next poll reports it.
    listed = [{ ...issue, title: "Bug (edited)", updated_at: "2026-12-02T00:00:00Z" }];
    const mark = env.store.listAfter(0, 10_000).length;
    await sync.syncProject(P);
    const fresh = env.store.listAfter(0, 10_000).slice(mark);
    expect(fresh.map((e) => e.type)).toContain("issue.updated");
    expect(env.data.issues(P, "all")[0]?.title).toBe("Bug (edited)");
  });
});
