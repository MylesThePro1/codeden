import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client";
import { DecisionsService } from "../src/services/decisions";
import type { ProjectService } from "../src/services/projects/project-service";
import { SessionLauncher } from "../src/services/sessions/launcher";

function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), "codeden-decisions-"));
  const db = openDatabase(join(dir, "codeden.db"));
  return { dir, db };
}

const projects = {
  list: () => [
    { id: "p1", name: "App", archivedAt: null },
    { id: "p2", name: "Other", archivedAt: null },
  ],
  get: (id: string) => {
    if (id === "p1") return { id: "p1", name: "App", archivedAt: null };
    if (id === "p2") return { id: "p2", name: "Other", archivedAt: null };
    throw new Error("not found");
  },
} as unknown as Pick<ProjectService, "list" | "get">;

describe("DecisionsService", () => {
  const dirs: string[] = [];
  const dbs: Array<ReturnType<typeof openDatabase>> = [];
  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function svc() {
    const { dir, db } = makeDb();
    dirs.push(dir);
    dbs.push(db);
    return new DecisionsService({ db: db.db, projects, now: () => "2026-12-16T10:00:00.000Z" });
  }

  it("records and supersedes by scope+topic, keeping history", () => {
    const s = svc();
    const first = s.record({
      scope: { kind: "global" },
      topic: "Package manager",
      body: "Use npm.",
    });
    expect(first.decision.status).toBe("active");
    expect(first.superseded).toBeNull();

    const second = s.record({
      scope: { kind: "global" },
      topic: "  package   MANAGER!! ",
      body: "Use pnpm.",
    });
    expect(second.decision.status).toBe("active");
    expect(second.decision.supersedesId).toBe(first.decision.id);
    expect(second.superseded?.id).toBe(first.decision.id);
    expect(second.superseded?.status).toBe("superseded");

    const listed = s.list();
    const global = listed.groups.find((g) => g.scope.kind === "global")!;
    expect(global.topics).toHaveLength(1);
    const topic = global.topics[0]!;
    expect(topic.active.body).toBe("Use pnpm.");
    expect(topic.active.status).toBe("active");
    expect(topic.history).toHaveLength(1);
    expect(topic.history[0]!.body).toBe("Use npm.");
    expect(topic.history[0]!.status).toBe("superseded");
  });

  it("does not collide across scope or topic", () => {
    const s = svc();
    s.record({ scope: { kind: "global" }, topic: "Package manager", body: "Use pnpm." });
    s.record({
      scope: { kind: "project", projectId: "p1" },
      topic: "Package manager",
      body: "Use bun.",
    });
    s.record({
      scope: { kind: "project", projectId: "p1" },
      topic: "Testing",
      body: "Use vitest.",
    });

    expect(
      s
        .activeForSession("p1")
        .map((d) => d.body)
        .sort(),
    ).toEqual(["Use bun.", "Use pnpm.", "Use vitest."]);
    expect(s.activeForSession("p2").map((d) => d.body)).toEqual(["Use pnpm."]);
    expect(s.activeForSession(null).map((d) => d.body)).toEqual(["Use pnpm."]);
  });
});

describe("Decision injection", () => {
  const dirs: string[] = [];
  const dbs: Array<ReturnType<typeof openDatabase>> = [];
  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function make() {
    const { dir, db } = makeDb();
    dirs.push(dir);
    dbs.push(db);
    const decisions = new DecisionsService({
      db: db.db,
      projects,
      now: () => "2026-12-16T10:00:00.000Z",
    });
    const runner = {
      runnerId: () => "r1",
      mcpProxyUrl: () => null,
      providers: () => [
        { id: "claude", displayName: "Claude", models: [], capabilities: { systemPrompt: true } },
      ],
    };
    const launcher = new SessionLauncher({
      decisions,
      repo: { turnCount: () => 0, find: () => null } as any,
      projects: { get: (id: string) => ({ id, kind: "local" }) } as any,
      runner: runner as any,
      inbox: {} as any,
      home: dir,
      worktreesDir: join(dir, "wt"),
      orchestratorDir: join(dir, "orch"),
      tokens: { mint: () => "t" } as any,
      startSlots: { acquire: async (_k: string, _onWait: any) => () => {} } as any,
    } as any);
    return { decisions, launcher };
  }

  it("injects active global+project decisions into session system prompt and excludes others", () => {
    const { decisions, launcher } = make();
    decisions.record({ scope: { kind: "global" }, topic: "Package manager", body: "Use pnpm." });
    decisions.record({
      scope: { kind: "global" },
      topic: "Package manager",
      body: "Use pnpm only.",
    }); // supersedes
    decisions.record({
      scope: { kind: "project", projectId: "p1" },
      topic: "Deploy",
      body: "Never deploy.",
    });
    decisions.record({
      scope: { kind: "project", projectId: "p2" },
      topic: "Other",
      body: "Ignore me.",
    });

    const session = {
      id: "s1",
      role: "agent",
      startedBy: { kind: "user" },
      provider: "claude",
      model: null,
      effort: null,
      autonomy: "full",
      planMode: false,
      cwd: "/tmp",
      worktreePath: "/tmp/wt",
      projectId: "p1",
    } as any;
    const prompt = (launcher as any).systemPrompt(session, { kind: "local", path: "/tmp/project" });
    expect(prompt).toContain("## Owner decisions");
    expect(prompt).toContain("Use pnpm only.");
    expect(prompt).not.toContain("Use pnpm.\n"); // old superseded body should not appear as active line
    expect(prompt).toContain("[global] Package manager: Use pnpm only.");
    expect(prompt).toContain("[this project] Deploy: Never deploy.");
    expect(prompt).not.toContain("Ignore me.");
  });

  it("omits decisions section when none apply", () => {
    const { launcher } = make();
    const session = {
      id: "s1",
      role: "agent",
      startedBy: { kind: "user" },
      provider: "claude",
      model: null,
      effort: null,
      autonomy: "full",
      planMode: false,
      cwd: "/tmp",
      worktreePath: "/tmp/wt",
      projectId: "p1",
    } as any;
    const prompt = (launcher as any).systemPrompt(session, { kind: "local", path: "/tmp/project" });
    expect(prompt).not.toContain("## Owner decisions");
  });
});
