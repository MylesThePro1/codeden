import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AutonomyLevel,
  Project,
  type Session,
  type StartSessionRequest,
} from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client";
import { EventStore } from "../src/events/store";
import {
  DelegateService,
  type DelegateServiceDeps,
} from "../src/services/delegate/delegate-service";
import { SessionRepo, type StoredStartMeta } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const TS = "2026-12-16T00:00:00.000Z";
const meta = (): StoredStartMeta => ({
  workspaceMode: "worktree",
  workspaceFallback: null,
  forced: null,
  queuedBehind: [],
});

interface Env {
  dir: string;
  service: DelegateService;
  started: StartSessionRequest[];
  close: () => Promise<void>;
}

let env: Env | undefined;
afterEach(async () => {
  await env?.close();
  env = undefined;
});

function makeEnv(opts: {
  parentAutonomy: AutonomyLevel;
  defaultAutonomy?: AutonomyLevel;
  projectAutonomy?: AutonomyLevel | null;
}): Env {
  const dir = mkdtempSync(join(tmpdir(), "codeden-delegate-autonomy-"));
  const database = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(database.db);
  const repo = new SessionRepo(database.db, store);
  const parentId = "parent-1";
  const parent: Session = {
    ...sampleSession,
    id: parentId,
    projectId: "p1",
    scope: { projectId: "p1" },
    status: "idle",
    autonomy: opts.parentAutonomy,
    createdAt: TS,
    updatedAt: TS,
  };
  repo.create(parent, meta());
  const project = Project.parse({
    kind: "local",
    id: "p1",
    name: "Widgets",
    slug: "widgets",
    path: "C:/work/widgets",
    defaultBranch: "main",
    defaultProvider: null,
    autonomy: opts.projectAutonomy ?? null,
    timezone: null,
    createdAt: TS,
    updatedAt: TS,
    archivedAt: null,
  });
  const started: StartSessionRequest[] = [];
  let n = 0;
  const sessions = {
    start: async (req: StartSessionRequest) => {
      started.push(req);
      return { status: "started" as const, sessionId: `child-${++n}` };
    },
    send: async () => ({ status: "sent" as const }),
  } as unknown as DelegateServiceDeps["sessions"];
  const projects = { get: () => project } as unknown as DelegateServiceDeps["projects"];
  const service = new DelegateService({
    db: database.db,
    store,
    repo,
    projects,
    sessions,
    providersOf: () => [],
    ...(opts.defaultAutonomy
      ? { defaultAutonomy: () => opts.defaultAutonomy as AutonomyLevel }
      : {}),
    sweepMs: 60_000,
  });
  return {
    dir,
    service,
    started,
    close: async () => {
      service.stop();
      database.close();
      await removeTree(dir);
    },
  };
}

const delegate = (e: Env, input: Record<string, unknown> = {}) =>
  e.service.delegate(
    { goal: "Check the widgets", ...input } as Parameters<DelegateService["delegate"]>[0],
    { parentSessionId: "parent-1", projectId: "p1" },
  );

describe("delegate child autonomy on an Unrestricted default (#699)", () => {
  it("starts a non-read-only child Unrestricted even when the parent is lower", async () => {
    for (const parentAutonomy of ["auto", "full", "supervised"] as const) {
      env = makeEnv({ parentAutonomy, defaultAutonomy: "unrestricted" });
      const started = await delegate(env);
      expect(started.autonomy, parentAutonomy).toBe("unrestricted");
      expect(env.started[0]?.autonomy, parentAutonomy).toBe("unrestricted");
      await env.close();
      env = undefined;
    }
  });

  it("keeps an editor preset and a lower requested level Unrestricted on that default", async () => {
    env = makeEnv({ parentAutonomy: "full", defaultAutonomy: "unrestricted" });
    expect((await delegate(env, { preset: "editor" })).autonomy).toBe("unrestricted");
    expect((await delegate(env, { autonomy: "auto" })).autonomy).toBe("unrestricted");
    expect(env.started.map((r) => r.autonomy)).toEqual(["unrestricted", "unrestricted"]);
  });

  it("honours the project's Unrestricted level over a lower global default", async () => {
    env = makeEnv({
      parentAutonomy: "auto",
      defaultAutonomy: "auto",
      projectAutonomy: "unrestricted",
    });
    expect((await delegate(env)).autonomy).toBe("unrestricted");
  });

  it("keeps deliberately read-only reviewers read-only, never asking for approval", async () => {
    env = makeEnv({ parentAutonomy: "unrestricted", defaultAutonomy: "unrestricted" });
    for (const preset of ["review", "architect"] as const) {
      expect((await delegate(env, { preset })).autonomy, preset).toBe("read_only");
    }
    expect((await delegate(env, { autonomy: "read_only" })).autonomy).toBe("read_only");
    expect(env.started.map((r) => r.autonomy)).toEqual(["read_only", "read_only", "read_only"]);
  });

  it("keeps a read-only parent's child read-only on that default", async () => {
    env = makeEnv({ parentAutonomy: "read_only", defaultAutonomy: "unrestricted" });
    expect((await delegate(env)).autonomy).toBe("read_only");
  });
});

describe("delegate child autonomy on a lower default", () => {
  it("caps the child at the lower of the parent, the requested level and the preset", async () => {
    env = makeEnv({ parentAutonomy: "full", defaultAutonomy: "auto" });
    expect((await delegate(env)).autonomy).toBe("full");
    expect((await delegate(env, { autonomy: "supervised" })).autonomy).toBe("supervised");
    expect((await delegate(env, { preset: "review" })).autonomy).toBe("read_only");
    expect((await delegate(env, { preset: "editor" })).autonomy).toBe("full");
  });

  it("never raises a child above an Auto parent", async () => {
    env = makeEnv({ parentAutonomy: "auto", defaultAutonomy: "auto" });
    expect((await delegate(env)).autonomy).toBe("auto");
    expect((await delegate(env, { autonomy: "unrestricted" })).autonomy).toBe("auto");
  });
});
