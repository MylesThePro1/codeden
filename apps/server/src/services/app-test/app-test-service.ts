import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  APP_TEST_DETAIL_LIMIT,
  APP_TEST_EVIDENCE_TEXT_LIMIT,
  APP_TEST_RUN_TIMEOUT_MS,
  type AppTestRun,
  type AppTestRunRequest,
  type AppTestScreenshotRef,
  type AppTestStep,
  redactSecrets,
} from "@codeden/contracts";
import { desc, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { appTestRuns } from "../../db/schema";
import type { EventStore } from "../../events/store";
import type { ArtifactService } from "../artifacts";
import type { BrowserAgent, BrowserService } from "../browser/browser-service";
import { badRequest, conflict, errorMessage } from "../errors";
import type { ProjectService } from "../projects/project-service";
import { isRemoteRunner, type RunnerDeps, runnerForSession } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import { DevServerLease } from "./dev-server";

export interface AppTestServiceDeps extends RunnerDeps {
  db: Db;
  store: EventStore;
  repo: SessionRepo;
  projects: Pick<ProjectService, "get">;
  artifacts: ArtifactService;
  browser: BrowserService;
  /** Root of the artifacts folder (screenshots come back through it). */
  artifactsDir: string;
  /** CodeDen's home folder. */
  home: string;
  log?: (message: string) => void;
}

/** Redact a text and keep it to `max` characters (the record is transcript-like evidence). */
function clean(text: string, max: number): string {
  const redacted = redactSecrets(text);
  return redacted.length > max ? `${redacted.slice(0, max - 1)}…` : redacted;
}

/**
 * The first step's `goto` URL when it names an absolute URL (it navigates there itself), so a
 * goto-only step list needs no separate target. A goto starting with `/` is relative: it needs
 * a base URL from the request, the saved test or a dev server.
 */
function firstAbsoluteGoto(steps: AppTestStep[]): string | undefined {
  const first = steps[0];
  return first?.kind === "goto" && !first.url.startsWith("/") ? first.url : undefined;
}

/**
 * Recorded app tests (#96): runs a step list on the session's own browser, saves the
 * screenshots as artifacts, and keeps one run record as an event plus its projection. The
 * target URL is explicit, saved with the test, or the project's dev server (started for the
 * run and stopped after it).
 */
export class AppTestService {
  /** Sessions with a run in flight: a second one would drive the same browser at once. */
  private readonly running = new Set<string>();

  constructor(private readonly deps: AppTestServiceDeps) {}

  async run(
    sessionId: string,
    request: AppTestRunRequest = {},
    by: BrowserAgent = { agent: "app-test" },
  ): Promise<AppTestRun> {
    const session = this.deps.repo.get(sessionId);
    if (!session.projectId) throw badRequest("The session has no project", "no_project");
    const project = this.deps.projects.get(session.projectId);
    // Frozen when the session was created, from the project's own folder (#96): neither a
    // worktree edit nor a later edit of the main checkout changes what this session runs.
    const frozen = session.appTest;
    const saved = frozen?.definition;
    const steps = request.steps ?? saved?.steps;
    if (!steps || steps.length === 0) {
      throw badRequest(
        "No app test steps: pass steps, or save appTest in .codeden/project.json",
        "no_app_test",
      );
    }
    if (this.running.has(sessionId)) {
      throw conflict("An app test is already running for this session", "app_test_running");
    }
    this.running.add(sessionId);
    const incoming = join(this.deps.artifactsDir, ".incoming", randomUUID());
    let lease: DevServerLease | undefined;
    try {
      // A first absolute goto navigates itself: no starting URL and no dev server then.
      let url = request.url ?? saved?.url;
      if (!url && firstAbsoluteGoto(steps) === undefined) {
        const dev = frozen?.devServer;
        if (!dev) {
          throw badRequest(
            "No URL to test: pass url, set devServer in .codeden/project.json, or start the steps with an absolute goto",
            "no_app_test_url",
          );
        }
        lease = await DevServerLease.start({
          config: dev,
          projectPath: project.path,
          projectId: project.id,
          home: this.deps.home,
        });
        url = lease.url;
      }
      await this.deps.browser.open(sessionId);
      const remote = isRemoteRunner(runnerForSession(this.deps, sessionId));
      if (!remote) mkdirSync(incoming, { recursive: true });
      const timeoutMs = request.timeoutMs ?? APP_TEST_RUN_TIMEOUT_MS;
      const result = await this.deps.browser.agentCommand(
        {
          name: "browser.appTest",
          ...by,
          sessionId,
          url,
          steps,
          ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
          ...(remote ? {} : { screenshotDir: incoming }),
        },
        timeoutMs + 30_000,
      );
      const screenshotRefs: string[] = [];
      const screenshots: AppTestScreenshotRef[] = [];
      for (const shot of result.screenshots) {
        const bytes = shot.path ? readFileSync(shot.path) : Buffer.from(shot.data ?? "", "base64");
        if (bytes.length === 0) continue;
        const artifact = this.deps.artifacts.save({
          bytes,
          name: `${shot.name}.png`,
          mediaType: "image/png",
          kind: "screenshot",
          projectId: project.id,
          sessionId,
        });
        screenshotRefs.push(artifact.id);
        screenshots.push({
          name: shot.name,
          artifactId: artifact.id,
          width: shot.width,
          height: shot.height,
          bytes: shot.bytes,
        });
      }
      const run: AppTestRun = {
        id: randomUUID(),
        sessionId,
        projectId: project.id,
        state: result.state,
        steps: result.steps.map((step) =>
          step.detail ? { ...step, detail: clean(step.detail, APP_TEST_DETAIL_LIMIT) } : step,
        ),
        screenshotRefs,
        ...(screenshots.length > 0 ? { screenshots } : {}),
        consoleSummary: result.consoleSummary,
        networkFailures: result.networkFailures.map((failure) => ({
          ...failure,
          url: clean(failure.url, APP_TEST_EVIDENCE_TEXT_LIMIT),
          failure:
            failure.failure === null ? null : clean(failure.failure, APP_TEST_EVIDENCE_TEXT_LIMIT),
        })),
        startedAt: result.startedAt,
        endedAt: result.endedAt,
        ...(result.error ? { error: clean(result.error, APP_TEST_DETAIL_LIMIT) } : {}),
      };
      this.deps.store.append([{ type: "app_test.run", sessionId, payload: { run } }]);
      return run;
    } finally {
      this.running.delete(sessionId);
      rmSync(incoming, { recursive: true, force: true });
      if (lease) {
        await lease.stop().catch((error: unknown) => {
          this.deps.log?.(`app test: stopping the dev server: ${errorMessage(error)}`);
        });
      }
    }
  }

  /** The session's recorded runs, newest first (from the projection, so it survives a restart). */
  list(sessionId: string, limit = 20): AppTestRun[] {
    return this.deps.db
      .select()
      .from(appTestRuns)
      .where(eq(appTestRuns.sessionId, sessionId))
      .orderBy(desc(appTestRuns.startedAt))
      .limit(limit)
      .all()
      .map((row) => row.run);
  }
}
