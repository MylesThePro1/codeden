import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Project,
  type RawEventEnvelope,
  type RunnerCommandName,
  type RunnerCommandOf,
  type Session,
  Settings,
  type StartSessionRequest,
  type StartSessionResponse,
} from "@codeden/contracts";
import { type Database, openDatabase } from "../../src/db/client";
import { EventStore } from "../../src/events/store";
import { ArtifactService } from "../../src/services/artifacts";
import type { Exec } from "../../src/services/exec";
import { GithubService, type GithubServiceDeps } from "../../src/services/github/github-service";
import { MergeFixService } from "../../src/services/github/merge-fix-service";
import { InboxService } from "../../src/services/inbox-service";
import { LocalWork } from "../../src/services/local-work/service";
import { ProjectService } from "../../src/services/projects/project-service";
import type { RunnerPort } from "../../src/services/runner-port";
import { MemorySecretStore } from "../../src/services/secrets";
import { SessionRepo } from "../../src/services/sessions/repo";
import { sampleSession } from "../helpers";
import { FakeGithub } from "./fake-github";
import { removeTree } from "./remove-tree";

/** A `GithubService` over a real SQLite database and a fake GitHub (no network, no runner). */
export interface GithubEnv {
  dir: string;
  gh: FakeGithub;
  db: Database;
  store: EventStore;
  service: GithubService;
  repo: SessionRepo;
  projects: ProjectService;
  artifacts: ArtifactService;
  inbox: InboxService;
  secrets: MemorySecretStore;
  /** The user settings the merge rail reads; tests may replace it between calls. */
  settings: Settings;
  /** Tokens `gh auth token` prints, in order (the last one repeats). */
  ghTokens: string[];
  /** Log lines the services emitted (sync logs: backoffs, degraded comment fills). */
  logs: string[];
  /** Runner commands received. */
  runnerCalls: Array<RunnerCommandOf<RunnerCommandName>>;
  /** Uncommitted files `git.status` reports. */
  dirtyFiles: string[];
  /** When set, a `git.push` without a lease fails with this git error (as after a rebase). */
  pushRejection: string | null;
  /** Merge-fix fixer starts/scripted sends (#130): the starter records and creates a session. */
  mergeFixStarts: StartSessionRequest[];
  mergeFixSends: Array<{ sessionId: string; text: string }>;
  /** Scripted `git.diff` patches by `fromRef` (merge-fix worktree inspection fixtures). */
  gitDiffs: Record<string, string>;
  /** Scripted `git.conflicts` enumeration (merge-fix actual-conflict fixtures). */
  mergeConflictPaths: string[];
  /** When set, `git.conflicts` fails with this git error (fail-closed fixtures, #149 delta). */
  conflictsError: string | null;
  /** Scripted `git.status` files (porcelain XY included); null: from `dirtyFiles`. */
  statusFiles: Array<{ path: string; status: string }> | null;
  events: RawEventEnvelope[];
  githubProject: Project;
  localProject: Project;
  addSession: (patch?: Partial<Session>) => Session;
  /** A cold `MergeFixService` over the same DB/store (restart simulation for #130 review). */
  coldMergeFix: () => MergeFixService;
  /**
   * `gh` signs in as another account: every earlier token is revoked (the next request gets a
   * 401) and `gh auth token` prints `token`, which GitHub knows as `login`.
   */
  switchAccount: (token: string, login: string) => void;
  close: () => Promise<void>;
}

const ts = "2026-11-07T10:00:00.000Z";

export interface GithubEnvOptions {
  /** Make `artifacts` a junction (a folder symlink elsewhere) to `artifacts-real`. */
  aliasArtifacts?: boolean;
  /** Rails for the work queue's send-to-PM / start-factory-item actions. */
  pmRail?: GithubServiceDeps["pmRail"];
  factoryRail?: GithubServiceDeps["factoryRail"];
  /** The user settings the merge rail reads; defaults to `Settings.parse({})`. */
  settings?: Settings;
  /** Azure DevOps service for Azure-backed project tests (#265). */
  azure?: GithubServiceDeps["azure"];
}

export function createGithubEnv(opts: GithubEnvOptions = {}): GithubEnv {
  const dir = mkdtempSync(join(tmpdir(), "codeden-gh-"));
  const db = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(db.db);
  const events: RawEventEnvelope[] = [];
  store.subscribe((batch) => events.push(...batch));
  const gh = new FakeGithub();
  const env = {
    ghTokens: ["tok-1"],
    logs: [] as string[],
    runnerCalls: [],
    dirtyFiles: [],
    pushRejection: null,
    mergeFixStarts: [],
    mergeFixSends: [],
    gitDiffs: {},
    mergeConflictPaths: [],
    conflictsError: null,
    statusFiles: null,
  } as unknown as GithubEnv;
  let ghCalls = 0;
  const exec: Exec = async (command, args) => {
    if (command === "gh" && args[0] === "auth") {
      const value = env.ghTokens[Math.min(ghCalls++, env.ghTokens.length - 1)] ?? "";
      return {
        code: value ? 0 : 1,
        stdout: `${value}\n`,
        stderr: "",
        notFound: false,
        timedOut: false,
        path: "gh",
      };
    }
    return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
  };
  const runner: RunnerPort = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: RunnerCommandOf<RunnerCommandName>) => {
      env.runnerCalls.push(command);
      if (command.name === "git.status") {
        return {
          branch: "x",
          ahead: 0,
          behind: 0,
          files: env.statusFiles ?? env.dirtyFiles.map((path) => ({ path, status: " M" })),
        };
      }
      if (command.name === "git.conflicts") {
        if (env.conflictsError) {
          throw Object.assign(new Error(env.conflictsError), { code: "git_failed" });
        }
        return { paths: env.mergeConflictPaths };
      }
      if (command.name === "git.diff") {
        return { diff: env.gitDiffs[command.fromRef] ?? "" };
      }
      if (command.name === "git.commit") {
        env.dirtyFiles = [];
        return { commit: "c0ffee1234567" };
      }
      if (command.name === "git.push") {
        if (env.pushRejection && !command.forceWithLease) {
          throw Object.assign(new Error(env.pushRejection), { code: "git_failed" });
        }
        return { remote: "origin", branch: command.branch ?? "x" };
      }
      if (command.name === "session.stop") {
        // Like the real runner: the provider exit is ingested before the request resolves.
        env.repo.update(command.sessionId, (s) => ({ ...s, status: "stopped" }));
      }
      return {};
    }) as RunnerPort["request"],
  };
  const projects = new ProjectService({ db: db.db, store, exec, projectsDir: dir });
  const repo = new SessionRepo(db.db, store);
  if (opts.aliasArtifacts) {
    mkdirSync(join(dir, "artifacts-real"));
    symlinkSync(join(dir, "artifacts-real"), join(dir, "artifacts"), "junction");
  } else {
    mkdirSync(join(dir, "artifacts"));
  }
  const artifacts = new ArtifactService(db.db, store, join(dir, "artifacts"));
  const inbox = new InboxService(db.db, store, () => async () => {});
  const secrets = new MemorySecretStore();
  const base = {
    isGitRepo: true,
    defaultBranch: "main",
    defaultProvider: null,
    autonomy: null,
    autonomyMode: "assisted" as const,
    visionPath: ".codeden/VISION.md",
    factoryLimits: {} as Project["factoryLimits"],
    killSwitch: false,
    blockTrainingModels: true,
    timezone: null,
    createdAt: ts,
    updatedAt: ts,
    archivedAt: null,
  };
  const githubProject = {
    ...base,
    id: "p-gh",
    name: "widgets",
    slug: "widgets",
    path: join(dir, "widgets"),
    kind: "github",
    github: {
      owner: gh.owner,
      repo: gh.repo,
      remoteUrl: "https://github.com/acme/widgets.git",
      defaultBranch: "main",
    },
  } as Project;
  const localProject = {
    ...base,
    id: "p-local",
    name: "notes",
    slug: "notes",
    path: join(dir, "notes"),
    kind: "local",
  } as Project;
  store.append([
    { type: "project.created", sessionId: null, payload: { project: githubProject } },
    { type: "project.created", sessionId: null, payload: { project: localProject } },
  ]);
  const local = new LocalWork({
    db: db.db,
    events: store,
    projects,
    repo,
    artifacts,
    exec,
    home: dir,
    runner,
  });
  const service = new GithubService({
    local,
    db: db.db,
    store,
    projects,
    repo,
    runner,
    artifacts,
    inbox,
    exec,
    secrets,
    // The data directory holds `artifacts/` like a real home, and is the sessions' worktree.
    home: dir,
    fetch: gh.fetch,
    baseUrl: "https://api.github.test",
    settings: { get: () => env.settings },
    ...(opts.azure ? { azure: opts.azure } : {}),
    log: (message: string) => env.logs.push(message),
    // Scripted merge-fix starter (#130): records the brief and creates the fixer session row;
    // the test then plays the agent (reports, result, GitHub state) deterministically.
    mergeFixSessions: {
      start: async (req: StartSessionRequest): Promise<StartSessionResponse> => {
        env.mergeFixStarts.push(req);
        const session = env.addSession({
          workKey: req.workKey,
          purpose: req.purpose,
          ...(req.workspace?.branch ? { branch: req.workspace.branch } : {}),
        });
        return { status: "started", sessionId: session.id };
      },
      send: async (sessionId: string, text: string) => {
        env.mergeFixSends.push({ sessionId, text });
        return { status: "queued" };
      },
    },
    pmRail: opts.pmRail,
    factoryRail: opts.factoryRail,
  });
  let n = 0;
  Object.assign(env, {
    dir,
    gh,
    db,
    store,
    service,
    repo,
    projects,
    artifacts,
    inbox,
    secrets,
    settings: opts.settings ?? Settings.parse({}),
    events,
    githubProject,
    localProject,
    addSession: (patch: Partial<Session> = {}) => {
      const session: Session = {
        ...sampleSession,
        id: `s${++n}`,
        projectId: githubProject.id,
        status: "idle",
        cwd: dir,
        worktreePath: dir,
        branch: `codeden/task-${n}`,
        baseBranch: "main",
        ...patch,
      };
      repo.create(session, {
        workspaceMode: "worktree",
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
      });
      return session;
    },
    coldMergeFix: () =>
      new MergeFixService({
        db: db.db,
        store,
        repo,
        projects,
        runner,
        github: {
          getPrStatus: (projectId, number) => service.getPrStatus(projectId, number),
          mergePr: (id, req) => service.mergePr(id, req),
          commentOnIssue: (projectId, number, body) =>
            service.commentOnIssue(projectId, number, body),
        },
      }),
    switchAccount: (token: string, login: string) => {
      gh.validTokens = new Set([token]);
      gh.accounts.set(token, login);
      env.ghTokens = [token];
    },
    close: async () => {
      service.stop();
      db.close();
      await removeTree(dir);
    },
  });
  return env;
}
