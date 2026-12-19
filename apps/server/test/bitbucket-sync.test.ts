import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Project, Project as ProjectSchema, type RawEventEnvelope } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import { BitbucketService } from "../src/services/bitbucket/service";
import type { ProjectService } from "../src/services/projects/project-service";
import { MemorySecretStore } from "../src/services/secrets";
import { removeTree } from "./support/remove-tree";

const TS = "2026-12-16T10:00:00.000Z";
const TOKEN = "bb-secret-token";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** In-memory Bitbucket Cloud REST API: issues, PRs and commit statuses the test can change. */
function fakeBitbucket() {
  const state = {
    issueTitle: "First issue",
    issueState: "open",
    pipeline: "SUCCESSFUL",
    prUpdated: TS,
    unauthorized: false,
    calls: [] as string[],
  };
  const pr = () => ({
    id: 1,
    title: "PR one",
    state: "OPEN",
    author: { nickname: "bob" },
    source: { branch: { name: "fix" }, commit: { hash: "abc123" } },
    destination: { branch: { name: "main" } },
    links: { html: { href: "https://bitbucket.org/acme/widgets/pull-requests/1" } },
    created_on: TS,
    updated_on: state.prUpdated,
    participants: [{ state: "approved", user: { nickname: "bob" }, participated_on: TS }],
    reviewers: [] as unknown[],
  });
  const fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    state.calls.push(`${url.pathname}${url.search}`);
    if (state.unauthorized) return json({ error: { message: "nope" } }, 401);
    const path = url.pathname;
    if (path === "/2.0/user") return json({ nickname: "octo" });
    if (path === "/2.0/repositories/acme/widgets/issues") {
      return json({
        values: [
          {
            id: 1,
            title: state.issueTitle,
            state: state.issueState,
            content: { raw: "Body" },
            reporter: { nickname: "ann" },
            created_on: TS,
            updated_on: TS,
            comment_count: 0,
            links: { html: { href: "https://bitbucket.org/acme/widgets/issues/1" } },
          },
        ],
      });
    }
    if (path === "/2.0/repositories/acme/widgets/pullrequests") {
      const wanted = url.searchParams.get("state");
      return json({ values: wanted === "OPEN" ? [pr()] : [] });
    }
    if (path === "/2.0/repositories/acme/widgets/pullrequests/1") return json(pr());
    if (path === "/2.0/repositories/acme/widgets/commit/abc123/statuses") {
      return json({
        values: [
          {
            key: "PIPELINE",
            name: "Pipeline",
            state: state.pipeline,
            url: "https://bitbucket.org/acme/widgets/addon/pipelines/home",
          },
        ],
      });
    }
    return json({ error: { message: "not found" } }, 404);
  };
  return { fetch, state };
}

let dir: string;
let db: Database;
let service: BitbucketService;
let bb: ReturnType<typeof fakeBitbucket>;
let secrets: MemorySecretStore;
let project: Project;
let events: RawEventEnvelope[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "codeden-bb-"));
  db = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(db.db);
  events = [];
  store.subscribe((batch) => events.push(...batch));
  secrets = new MemorySecretStore();
  await secrets.set("bitbucket.token", TOKEN);
  bb = fakeBitbucket();
  project = ProjectSchema.parse({
    id: "p-bb",
    kind: "bitbucket",
    name: "widgets",
    slug: "widgets",
    path: join(dir, "widgets"),
    defaultBranch: "main",
    defaultProvider: null,
    autonomy: null,
    timezone: null,
    createdAt: TS,
    updatedAt: TS,
    archivedAt: null,
    bitbucket: {
      workspace: "acme",
      repo: "widgets",
      remoteUrl: "git@bitbucket.org:acme/widgets.git",
      defaultBranch: "main",
    },
  });
  service = new BitbucketService({
    db: db.db,
    store,
    projects: { list: () => [project] } as unknown as ProjectService,
    secrets,
    fetch: bb.fetch,
    baseUrl: "https://api.bitbucket.test/2.0",
    syncJitterMs: () => 0,
  });
});

afterEach(async () => {
  service.stop();
  db.close();
  await removeTree(dir);
});

describe("bitbucket reads", () => {
  it("connects with the keychain token and never returns it", async () => {
    const connection = await service.connection();
    expect(connection).toMatchObject({ connected: true, source: "keychain", login: "octo" });
    expect(JSON.stringify(connection)).not.toContain(TOKEN);
    expect(bb.state.calls).toContain("/2.0/user");
  });

  it("says how to connect when no token is stored", async () => {
    await secrets.delete("bitbucket.token");
    const fresh = new BitbucketService({
      db: db.db,
      store: new EventStore(db.db),
      projects: { list: () => [project] } as unknown as ProjectService,
      secrets,
      fetch: bb.fetch,
      baseUrl: "https://api.bitbucket.test/2.0",
    });
    const connection = await fresh.connection();
    expect(connection.connected).toBe(false);
    expect(connection.message).toContain("Bitbucket token");
  });

  it("imports issues and PRs with checks from commit statuses", async () => {
    await service.sync.syncProject(project.id);
    const synced = events.find((e) => e.type === "github.synced");
    expect(synced).toBeTruthy();
    expect(service.data.issue(project.id, 1)?.title).toBe("First issue");
    const pr = service.data.pr(project.id, 1);
    expect(pr?.checks.state).toBe("success");
    expect(pr?.checks.checks[0]?.name).toBe("Pipeline");
    expect(pr?.reviewDecision).toBe("approved");
    // Bitbucket does not expose mergeability: the slice names that gap as unknown.
    expect(pr?.mergeable).toBe("unknown");
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it("diffs later changes into the existing events", async () => {
    await service.sync.syncProject(project.id);
    bb.state.issueTitle = "Renamed";
    bb.state.pipeline = "FAILED";
    bb.state.prUpdated = "2026-12-16T11:00:00.000Z";
    await service.sync.syncProject(project.id);
    const updated = events.find(
      (e) =>
        e.type === "issue.updated" &&
        (e.payload as { changes?: string[] }).changes?.includes("title"),
    );
    expect(updated).toBeTruthy();
    expect(events.some((e) => e.type === "pr.checks_failed")).toBe(true);
    expect(service.data.pr(project.id, 1)?.checks.state).toBe("failure");
  });

  it("drops a rejected token and asks for a new one", async () => {
    bb.state.unauthorized = true;
    const connection = await service.connection();
    expect(connection.connected).toBe(false);
    expect(connection.message).toContain("rejected");
    expect(JSON.stringify(connection)).not.toContain(TOKEN);
  });
});
