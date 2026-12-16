import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AppTestRunnerResult,
  AppTestRunRequest,
  NewEvent,
  Project,
  RunnerCommandName,
  RunnerCommandOf,
  Session,
} from "@codeden/contracts";
import { desc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/db/client";
import { appTestRuns } from "../src/db/schema";
import { EventStore } from "../src/events/store";
import { AppTestService } from "../src/services/app-test/app-test-service";
import { ArtifactService } from "../src/services/artifacts";
import { BrowserService } from "../src/services/browser/browser-service";
import type { Exec } from "../src/services/exec";
import { listening } from "../src/services/preview/process";
import { ProjectService } from "../src/services/projects/project-service";
import type { RunnerPort } from "../src/services/runner-port";
import { SessionRepo } from "../src/services/sessions/repo";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const TS = "2026-12-15T10:00:00.000Z";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

type Command = RunnerCommandOf<RunnerCommandName>;

function runnerResult(overrides: Partial<AppTestRunnerResult> = {}): AppTestRunnerResult {
  return {
    state: "passed",
    steps: [
      { index: 0, kind: "goto", status: "passed", durationMs: 30 },
      { index: 1, kind: "assertText", status: "passed", durationMs: 40 },
    ],
    screenshots: [],
    consoleSummary: { total: 0, errors: 0, warnings: 0 },
    networkFailures: [],
    startedAt: TS,
    endedAt: TS,
    ...overrides,
  };
}

interface Env {
  dir: string;
  db: Database;
  store: EventStore;
  service: AppTestService;
  artifacts: ArtifactService;
  project: Project;
  session: Session;
  /** Commands the fake runner got, in order. */
  calls: Command[];
  /** What `browser.appTest` answers next. */
  result: AppTestRunnerResult;
  close: () => Promise<void>;
}

function createEnv(): Env {
  const dir = mkdtempSync(join(tmpdir(), "codeden-app-test-"));
  const db = openDatabase(join(dir, "codeden.db"));
  const store = new EventStore(db.db);
  const exec: Exec = async () => ({
    code: 0,
    stdout: "",
    stderr: "",
    notFound: false,
    timedOut: false,
    path: null,
  });
  const calls: Command[] = [];
  let result = runnerResult();
  const runner = {
    isConnected: () => true,
    runnerId: () => "r1",
    providers: () => [],
    mcpProxyUrl: () => null,
    waitForConnection: async () => true,
    request: (async (command: Command) => {
      calls.push(command);
      if (command.name === "browser.open") return { cdpUrl: null, tabs: [], engine: "runner" };
      if (command.name === "browser.appTest") return result;
      return {};
    }) as RunnerPort["request"],
  } as RunnerPort;
  const projects = new ProjectService({ db: db.db, store, exec, projectsDir: dir });
  const repo = new SessionRepo(db.db, store);
  mkdirSync(join(dir, "artifacts"), { recursive: true });
  const artifacts = new ArtifactService(db.db, store, join(dir, "artifacts"));
  const project = {
    id: "p1",
    name: "widgets",
    slug: "widgets",
    path: join(dir, "widgets"),
    kind: "local",
    isGitRepo: true,
    defaultBranch: "main",
    defaultProvider: null,
    autonomy: null,
    autonomyMode: "assisted",
    visionPath: ".codeden/VISION.md",
    factoryLimits: {},
    killSwitch: false,
    blockTrainingModels: true,
    timezone: null,
    createdAt: TS,
    updatedAt: TS,
    archivedAt: null,
  } as unknown as Project;
  mkdirSync(join(project.path, ".codeden"), { recursive: true });
  store.append([{ type: "project.created", sessionId: null, payload: { project } }]);
  const session: Session = {
    ...sampleSession,
    id: "s1",
    projectId: project.id,
    cwd: project.path,
    worktreePath: project.path,
  };
  repo.create(session, {
    workspaceMode: "worktree",
    workspaceFallback: null,
    forced: null,
    queuedBehind: [],
  });
  const browser = new BrowserService({ runner, repo });
  const env = {
    dir,
    db,
    store,
    artifacts,
    project,
    session,
    calls,
    get result() {
      return result;
    },
    set result(next: AppTestRunnerResult) {
      result = next;
    },
    service: new AppTestService({
      runner,
      db: db.db,
      store,
      repo,
      projects,
      artifacts,
      browser,
      artifactsDir: join(dir, "artifacts"),
    }),
    close: async () => {
      db.close();
      await removeTree(dir);
    },
  };
  return env as Env;
}

let env: Env;

beforeEach(() => {
  env = createEnv();
});

afterEach(async () => {
  await env.close();
});

/** An HTTP server on a free port, as a dev server someone already runs. */
async function occupied(): Promise<{ server: Server; port: number }> {
  const server = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

const writeConfig = (config: unknown) =>
  writeFileSync(join(env.project.path, ".codeden", "project.json"), JSON.stringify(config));

describe("app tests (#96)", () => {
  it("runs the saved steps, saves screenshots and records one run", async () => {
    const shot = join(env.dir, "home.png");
    writeFileSync(shot, PNG);
    writeConfig({
      appTest: {
        name: "home",
        url: "http://localhost:5173/",
        steps: [
          { kind: "goto", url: "http://localhost:5173/" },
          { kind: "assertText", text: "Welcome" },
        ],
      },
    });
    env.result = runnerResult({
      screenshots: [{ name: "home", path: shot, width: 1, height: 1, bytes: PNG.length }],
    });
    const run = await env.service.run("s1", {});
    expect(run.state).toBe("passed");
    expect(run.steps.map((s) => s.status)).toEqual(["passed", "passed"]);
    expect(run.screenshotRefs).toHaveLength(1);
    const artifact = env.artifacts.get(run.screenshotRefs[0] as string);
    expect(artifact).toMatchObject({ kind: "screenshot", sessionId: "s1", projectId: "p1" });
    // The saved definition supplied the steps and the URL.
    const call = env.calls.find((c) => c.name === "browser.appTest");
    expect(call?.url).toBe("http://localhost:5173/");
    expect(call?.steps.map((s) => s.kind)).toEqual(["goto", "assertText"]);
    expect(env.service.list("s1")).toEqual([run]);
  });

  it("rebuilds the run from the event log", async () => {
    writeConfig({
      appTest: {
        url: "http://localhost:5173/",
        steps: [{ kind: "goto", url: "http://localhost:5173/" }],
      },
    });
    const run = await env.service.run("s1", {});
    const fresh = openDatabase(join(env.dir, "rebuilt.db"));
    try {
      const freshStore = new EventStore(fresh.db);
      freshStore.append(
        env.store
          .listAfter(0, 10_000)
          .map((e) => ({ type: e.type, sessionId: e.sessionId, payload: e.payload }) as NewEvent),
      );
      const rows = fresh.db
        .select()
        .from(appTestRuns)
        .where(eq(appTestRuns.sessionId, "s1"))
        .orderBy(desc(appTestRuns.startedAt))
        .all();
      expect(rows.map((r) => r.run)).toEqual([run]);
    } finally {
      fresh.close();
    }
  });

  it("redacts and bounds the evidence it records", async () => {
    writeConfig({
      appTest: {
        url: "http://localhost:5173/",
        steps: [{ kind: "goto", url: "http://localhost:5173/" }],
      },
    });
    const token = "AKIAABCDEFGHIJKLMNOP";
    env.result = runnerResult({
      state: "failed",
      steps: [
        {
          index: 0,
          kind: "assertText",
          status: "failed",
          detail: `Text missing; a token was ${token} `.repeat(200),
          durationMs: 12,
        },
      ],
      networkFailures: [
        {
          method: "GET",
          url: `http://localhost:5173/api?key=${token}`,
          status: 500,
          failure: null,
        },
      ],
    });
    const run = await env.service.run("s1", {});
    const detail = run.steps[0]?.detail ?? "";
    expect(detail).not.toContain(token);
    expect(detail).toContain("***");
    expect(detail.length).toBeLessThanOrEqual(2_000);
    expect(run.networkFailures[0]?.url).not.toContain(token);
  });

  it("refuses a port already in use, starts nothing, and leaves that server running", async () => {
    const { server, port } = await occupied();
    try {
      writeConfig({ devServer: { command: "node never-runs.mjs", port } });
      const request: AppTestRunRequest = {
        steps: [{ kind: "goto", url: `http://127.0.0.1:${port}/` }],
      };
      await expect(env.service.run("s1", request)).rejects.toMatchObject({
        code: "dev_server_port_in_use",
      });
      await expect(env.service.run("s1", request)).rejects.toThrow(String(port));
      expect(env.calls.map((c) => c.name)).not.toContain("browser.appTest");
      expect(await listening(`http://127.0.0.1:${port}/`)).toBe(true);
    } finally {
      await close(server);
    }
  });

  it("starts the dev server for the run and stops only it afterwards", async () => {
    const { server, port } = await occupied();
    await close(server);
    writeFileSync(
      join(env.project.path, "dev-server.mjs"),
      [
        'import { createServer } from "node:http";',
        "const port = Number(process.argv[2]);",
        'createServer((_req, res) => res.end("ok")).listen(port, "127.0.0.1");',
      ].join("\n"),
    );
    writeConfig({ devServer: { command: `node dev-server.mjs ${port}`, port } });
    const run = await env.service.run("s1", {
      steps: [{ kind: "goto", url: `http://127.0.0.1:${port}/` }],
    });
    expect(run.state).toBe("passed");
    const call = env.calls.find((c) => c.name === "browser.appTest");
    expect(call).toMatchObject({ url: `http://127.0.0.1:${port}/` });
    expect(await listening(`http://127.0.0.1:${port}/`)).toBe(false);
  });

  it("uses an explicit URL without touching a dev server", async () => {
    const { server, port } = await occupied();
    try {
      writeConfig({ devServer: { command: "node never-runs.mjs", port } });
      const url = `http://127.0.0.1:${port}/`;
      const run = await env.service.run("s1", {
        url,
        steps: [{ kind: "goto", url }],
      } satisfies AppTestRunRequest);
      expect(run.state).toBe("passed");
      expect(env.calls.find((c) => c.name === "browser.appTest")).toMatchObject({ url });
      expect(await listening(url)).toBe(true);
    } finally {
      await close(server);
    }
  });

  it("asks for steps when neither the request nor the project has any", async () => {
    writeConfig({});
    await expect(env.service.run("s1", {})).rejects.toMatchObject({ code: "no_app_test" });
  });
});
