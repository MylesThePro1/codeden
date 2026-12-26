import { z } from "zod";
import { Id, Timestamp } from "./common";
import { BrowserElementRef } from "./runner/browser";

/**
 * Recorded app tests (§12.2): an ordered list of steps an agent (or the browser panel) runs
 * against the session's own browser, with assertions and one run record. A smoke run, not a
 * test framework: no hooks, retries, loops or discovery. The project's own suite stays a
 * `checks` entry.
 */

/** Most steps one app test may have. */
export const APP_TEST_MAX_STEPS = 50;
/** Deadline for one step when it sets none. */
export const APP_TEST_STEP_TIMEOUT_MS = 15_000;
/** Longest deadline one step may set. */
export const APP_TEST_MAX_STEP_TIMEOUT_MS = 60_000;
/** Deadline for a whole run when it sets none. */
export const APP_TEST_RUN_TIMEOUT_MS = 120_000;
/** Longest deadline a run may set. */
export const APP_TEST_MAX_RUN_TIMEOUT_MS = 300_000;
/** Characters kept of one step's failure detail (or the run's error). */
export const APP_TEST_DETAIL_LIMIT = 2_000;
/** Entries kept of each kind of evidence (console errors, network failures). */
export const APP_TEST_EVIDENCE_LIMIT = 10;
/** Characters kept of one evidence entry's text. */
export const APP_TEST_EVIDENCE_TEXT_LIMIT = 500;

const StepTimeout = z.int().min(1_000).max(APP_TEST_MAX_STEP_TIMEOUT_MS).optional();
const TargetText = z.string().min(1).max(2_000);

/** One step of an app test, discriminated on `kind`. */
export const AppTestStepKind = z.enum([
  "goto",
  "click",
  "fill",
  "assertText",
  "assertSelector",
  "assertStatusBelow",
  "assertNoConsoleErrors",
  "screenshot",
]);
export type AppTestStepKind = z.infer<typeof AppTestStepKind>;

const AppTestStepShape = z.discriminatedUnion("kind", [
  /** Open a URL in the active tab. */
  z.object({ kind: z.literal("goto"), url: z.string().min(1).max(8_000) }),
  /** Click an element: by a snapshot ref, or by its visible text (exactly one). */
  z.object({
    kind: z.literal("click"),
    timeoutMs: StepTimeout,
    ref: BrowserElementRef.optional(),
    text: TargetText.optional(),
  }),
  /** Replace an editable element's value: by ref or by label (exactly one). */
  z.object({
    kind: z.literal("fill"),
    timeoutMs: StepTimeout,
    ref: BrowserElementRef.optional(),
    label: TargetText.optional(),
    text: z.string().max(100_000),
  }),
  /** The text appears (waits for it). */
  z.object({ kind: z.literal("assertText"), timeoutMs: StepTimeout, text: TargetText }),
  /** The selector matches a visible element (waits for it). */
  z.object({
    kind: z.literal("assertSelector"),
    timeoutMs: StepTimeout,
    selector: z.string().min(1).max(2_000),
  }),
  /**
   * Every response seen during the run has a status below `status`, and no request failed.
   * Waits for the network to settle first (bounded).
   */
  z.object({
    kind: z.literal("assertStatusBelow"),
    timeoutMs: StepTimeout,
    status: z.int().min(100).max(599),
  }),
  /** No console entry at `level` or above (default `error`; `pageerror` counts as an error). */
  z.object({
    kind: z.literal("assertNoConsoleErrors"),
    timeoutMs: StepTimeout,
    level: z.enum(["warning", "error"]).optional(),
  }),
  /** Save a PNG named `name` (a slug). */
  z.object({
    kind: z.literal("screenshot"),
    name: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/, "A name of letters, digits, - and _, up to 60"),
  }),
]);

/** A step, with its cross-field rules (click/fill name exactly one target). */
export const AppTestStep = AppTestStepShape.superRefine((step, ctx) => {
  if (step.kind === "click" && (step.ref === undefined) === (step.text === undefined)) {
    ctx.addIssue({ code: "custom", path: ["ref"], message: "Give exactly one of ref or text" });
  }
  if (step.kind === "fill" && (step.ref === undefined) === (step.label === undefined)) {
    ctx.addIssue({ code: "custom", path: ["ref"], message: "Give exactly one of ref or label" });
  }
});
export type AppTestStep = z.infer<typeof AppTestStep>;

/**
 * A saved app test in `.codeden/project.json`'s `appTest` key: an optional name and starting
 * URL, and the steps. Read from the project's own folder (like `checks`), never a worktree.
 */
export const AppTestDefinition = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  url: z.string().min(1).max(8_000).optional(),
  steps: z.array(AppTestStep).min(1).max(APP_TEST_MAX_STEPS),
});
export type AppTestDefinition = z.infer<typeof AppTestDefinition>;

/** What the browser panel and `browser_run_app_test` ask for: saved steps and URL unless overridden. */
export const AppTestRunRequest = z.object({
  /**
   * The page to test. Without one: the saved test's URL, else the first step's absolute `goto`
   * URL, else the project's frozen dev server (started for the run).
   */
  url: z.string().min(1).max(8_000).optional(),
  steps: z.array(AppTestStep).min(1).max(APP_TEST_MAX_STEPS).optional(),
  timeoutMs: z.int().min(1_000).max(APP_TEST_MAX_RUN_TIMEOUT_MS).optional(),
});
export type AppTestRunRequest = z.infer<typeof AppTestRunRequest>;

/** Where one step ended. */
export const AppTestStepStatus = z.enum(["passed", "failed", "skipped"]);
export type AppTestStepStatus = z.infer<typeof AppTestStepStatus>;

/** One step's result: what it was, how it ended, why (bounded) and how long it took. */
export const AppTestStepResult = z.object({
  /** Position in the step list, from 0. */
  index: z.int().nonnegative(),
  kind: AppTestStepKind,
  status: AppTestStepStatus,
  /** Why it failed (bounded, redacted by the server). */
  detail: z.string().max(APP_TEST_DETAIL_LIMIT).optional(),
  durationMs: z.int().nonnegative(),
});
export type AppTestStepResult = z.infer<typeof AppTestStepResult>;

/** How a run ended: `running` until it has one of the others. */
export const AppTestRunState = z.enum(["running", "passed", "failed", "error"]);
export type AppTestRunState = z.infer<typeof AppTestRunState>;

/** Counts of the console entries seen during a run. */
export const AppTestConsoleSummary = z.object({
  total: z.int().nonnegative(),
  errors: z.int().nonnegative(),
  warnings: z.int().nonnegative(),
});
export type AppTestConsoleSummary = z.infer<typeof AppTestConsoleSummary>;

/** A failed or 4xx/5xx request seen during a run (bounded, redacted by the server). */
export const AppTestNetworkFailure = z.object({
  method: z.string().max(20),
  url: z.string().max(APP_TEST_EVIDENCE_TEXT_LIMIT),
  status: z.int().nullable(),
  failure: z.string().max(APP_TEST_EVIDENCE_TEXT_LIMIT).nullable(),
});
export type AppTestNetworkFailure = z.infer<typeof AppTestNetworkFailure>;

/**
 * A screenshot a run took: its step name, and the PNG as a path on the runner's disk
 * (`screenshotDir` given) or inline base64. The server saves it as an artifact; the run
 * record keeps it as an `AppTestScreenshotRef` with that artifact's id.
 */
export const AppTestScreenshot = z.object({
  name: z.string().max(100),
  path: z.string().max(4_000).optional(),
  data: z.base64().optional(),
  width: z.int().positive(),
  height: z.int().positive(),
  bytes: z.int().nonnegative(),
});
export type AppTestScreenshot = z.infer<typeof AppTestScreenshot>;

/** A screenshot as the run record keeps it: its step name and the artifact it was saved as. */
export const AppTestScreenshotRef = z.object({
  name: z.string().max(100),
  artifactId: Id,
  width: z.int().positive(),
  height: z.int().positive(),
  bytes: z.int().nonnegative(),
});
export type AppTestScreenshotRef = z.infer<typeof AppTestScreenshotRef>;

/** What the runner answers for `browser.appTest`: the record before the server stores it. */
export const AppTestRunnerResult = z.object({
  state: z.enum(["passed", "failed", "error"]),
  steps: z.array(AppTestStepResult).max(APP_TEST_MAX_STEPS),
  screenshots: z.array(AppTestScreenshot).max(APP_TEST_MAX_STEPS),
  consoleSummary: AppTestConsoleSummary,
  networkFailures: z.array(AppTestNetworkFailure).max(APP_TEST_EVIDENCE_LIMIT),
  startedAt: Timestamp,
  endedAt: Timestamp,
  error: z.string().max(APP_TEST_DETAIL_LIMIT).optional(),
});
export type AppTestRunnerResult = z.infer<typeof AppTestRunnerResult>;

/** One recorded run, stored as an event and projected: what Proof and the panel read. */
export const AppTestRun = z.object({
  id: Id,
  sessionId: Id,
  projectId: Id,
  state: AppTestRunState,
  steps: z.array(AppTestStepResult),
  /** The screenshot artifacts it took, by id (oldest first; the same order as `screenshots`). */
  screenshotRefs: z.array(Id),
  /**
   * The screenshots with the artifact each was saved as (the server fills `artifactId`; the
   * runner only knows the PNG). Absent from runs recorded before this field existed.
   */
  screenshots: z.array(AppTestScreenshotRef).optional(),
  consoleSummary: AppTestConsoleSummary,
  networkFailures: z.array(AppTestNetworkFailure),
  startedAt: Timestamp,
  endedAt: Timestamp.optional(),
  error: z.string().max(APP_TEST_DETAIL_LIMIT).optional(),
});
export type AppTestRun = z.infer<typeof AppTestRun>;

/** `POST /api/sessions/:id/browser/app-test` and the MCP tool's answer: the recorded run. */
export const AppTestRunResponse = z.object({ run: AppTestRun });
export type AppTestRunResponse = z.infer<typeof AppTestRunResponse>;

/** `GET /api/sessions/:id/browser/app-tests`: the session's recorded runs, newest first. */
export const AppTestRunsResponse = z.object({ runs: z.array(AppTestRun) });
export type AppTestRunsResponse = z.infer<typeof AppTestRunsResponse>;

/**
 * `browser.appTest`: run the steps on the session's browser. `url` opens first; a screenshot
 * step writes `<screenshotDir>/<slug>.png` when the server shares the runner's disk, else
 * returns inline base64 (the server saves each as an artifact either way).
 */
export const AppTestCommands = [
  z.object({
    name: z.literal("browser.appTest"),
    sessionId: Id,
    url: z.string().min(1).max(8_000).optional(),
    steps: z.array(AppTestStep).min(1).max(APP_TEST_MAX_STEPS),
    timeoutMs: z.int().min(1).max(APP_TEST_MAX_RUN_TIMEOUT_MS).optional(),
    screenshotDir: z.string().min(1).max(4_000).optional(),
    /** Whose element refs the steps use (`BrowserAgentFields`). */
    agent: z.string().min(1).max(200).optional(),
  }),
] as const;

/** Result schemas for the app test commands, spread into `RunnerCommandResults`. */
export const AppTestCommandResults = {
  "browser.appTest": AppTestRunnerResult,
};
