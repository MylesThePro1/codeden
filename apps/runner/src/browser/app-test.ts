import { join } from "node:path";
import {
  APP_TEST_DETAIL_LIMIT,
  APP_TEST_EVIDENCE_LIMIT,
  APP_TEST_EVIDENCE_TEXT_LIMIT,
  APP_TEST_RUN_TIMEOUT_MS,
  APP_TEST_STEP_TIMEOUT_MS,
  type AppTestRunnerResult,
  type AppTestScreenshot,
  type AppTestStep,
  type AppTestStepResult,
  type BrowserConsoleEntry,
  type BrowserNetworkEntry,
  SCREENSHOT_INLINE_MAX_BYTES,
} from "@codeden/contracts";
import { CommandError } from "../errors";
import { aimAt, click, onElement, target } from "./agent";
import { fill } from "./fill";
import type { By } from "./looks";
import { screenshot } from "./screenshot";
import type { BrowserSession } from "./session";

export interface AppTestOptions {
  tabId?: string;
  /** Deadline for the whole run (default `APP_TEST_RUN_TIMEOUT_MS`). */
  timeoutMs?: number;
  /** Where screenshot steps write their PNGs; without it they come back inline. */
  screenshotDir?: string;
}

/** Keep a text to `max` characters, with an ellipsis when it was cut. */
function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Severity of a console level, for `assertNoConsoleErrors`. */
function rank(level: string): number {
  if (level === "error" || level === "pageerror" || level === "assert") return 3;
  if (level === "warning") return 2;
  return 1;
}

function consoleLine(e: BrowserConsoleEntry): string {
  return `[${e.level}] ${clip(e.text, APP_TEST_EVIDENCE_TEXT_LIMIT)}`;
}

function networkLine(e: BrowserNetworkEntry): string {
  const end = e.failure ?? (e.status === null ? "no response" : String(e.status));
  const url = clip(e.url, APP_TEST_EVIDENCE_TEXT_LIMIT);
  return `${e.method} ${url} -> ${end}`;
}

/** The first entries, bounded, saying how many were left out. */
function evidence(lines: string[]): string {
  const shown = lines.slice(0, APP_TEST_EVIDENCE_LIMIT);
  const more = lines.length - shown.length;
  return [...shown, ...(more > 0 ? [`… and ${more} more`] : [])].join("\n");
}

/** Race a step against its deadline, so a stuck call fails the step instead of the run. */
function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CommandError("timeout", `${what} timed out after ${ms}ms`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

interface StepOutcome {
  detail?: string;
  screenshot?: AppTestScreenshot;
}

/** What the run has spent so far, across steps. */
interface RunBudget {
  /** Inline screenshot bytes (a remote runner sends PNGs in the result). */
  inlineBytes: number;
}

/** Run one step; a failure throws with the bounded detail the run record keeps. */
async function runStep(
  session: BrowserSession,
  by: By,
  step: AppTestStep,
  index: number,
  opts: AppTestOptions,
  since: number,
  timeout: number,
  budget: RunBudget,
): Promise<StepOutcome> {
  const tabId = opts.tabId;
  const { page } = target(session, tabId);
  switch (step.kind) {
    case "goto":
      await session.navigate(step.url, tabId);
      return {};
    case "click": {
      if (step.ref) {
        const { dialog } = await click(session, by, step.ref, { tabId });
        if (dialog) {
          throw new CommandError(
            "dialog_open",
            `A ${dialog.type} dialog opened: "${clip(dialog.message, APP_TEST_EVIDENCE_TEXT_LIMIT)}". Answer it with browser_dialog, then run the test again.`,
          );
        }
      } else {
        await page
          .getByText(step.text ?? "")
          .first()
          .click({ timeout });
      }
      return {};
    }
    case "fill": {
      if (step.ref) {
        const aimed = await aimAt(session, by, step.ref, tabId);
        await onElement(session, by, aimed, () =>
          fill(
            session.looks.documents,
            { doc: aimed.aim.doc, node: aimed.node, el: aimed.el },
            step.text,
          ),
        );
      } else {
        await page
          .getByLabel(step.label ?? "")
          .first()
          .fill(step.text, { timeout });
      }
      return {};
    }
    case "assertText":
      await page.getByText(step.text).first().waitFor({ state: "visible", timeout });
      return {};
    case "assertSelector":
      await page.locator(step.selector).first().waitFor({ state: "visible", timeout });
      return {};
    case "assertStatusBelow": {
      // Let a flaky page settle; if it never idles, judge what was seen so far.
      await page.waitForLoadState("networkidle", { timeout }).catch(() => undefined);
      const bad = session.logs
        .networkEntries({ tabId, since, limit: 1_000 })
        .filter((e) => (e.status !== null && e.status >= step.status) || e.failure !== null);
      if (bad.length > 0) {
        throw new CommandError(
          "assert_failed",
          `${bad.length} request(s) failed or answered ${step.status} or above:\n${evidence(bad.map(networkLine))}`,
        );
      }
      return {};
    }
    case "assertNoConsoleErrors": {
      // Late errors (an async handler, a rejected fetch) can arrive after the last step:
      // let the page settle first, bounded by the step deadline.
      await page.waitForLoadState("networkidle", { timeout }).catch(() => undefined);
      const min = step.level === "warning" ? 2 : 3;
      const bad = session.logs
        .consoleEntries({ tabId, since, limit: 1_000 })
        .filter((e) => rank(e.level) >= min);
      if (bad.length > 0) {
        const level = step.level === "warning" ? "warnings or errors" : "errors";
        throw new CommandError(
          "assert_failed",
          `${bad.length} console ${level}:\n${evidence(bad.map(consoleLine))}`,
        );
      }
      return {};
    }
    case "screenshot": {
      const path = opts.screenshotDir
        ? join(opts.screenshotDir, `${String(index + 1).padStart(2, "0")}-${step.name}.png`)
        : undefined;
      const shot = await screenshot(session, by, path, { tabId });
      if (!path) {
        budget.inlineBytes += shot.bytes;
        if (budget.inlineBytes > SCREENSHOT_INLINE_MAX_BYTES) {
          throw new CommandError(
            "too_large",
            "The run's screenshots are too large to send inline; run it where the server shares the runner's disk",
          );
        }
      }
      return {
        screenshot: {
          name: step.name,
          path: shot.path,
          data: shot.data,
          width: shot.width,
          height: shot.height,
          bytes: shot.bytes,
        },
      };
    }
  }
}

/**
 * Run a recorded app test on a session's browser (§12.2): the steps in order, each with its own
 * deadline, stopping at the first failure (the rest are `skipped`). Assertions wait on the page,
 * so a page that settles inside the wait passes; nothing sleeps for a fixed time.
 */
export async function runAppTest(
  session: BrowserSession,
  by: By,
  url: string | undefined,
  steps: AppTestStep[],
  opts: AppTestOptions = {},
): Promise<AppTestRunnerResult> {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const deadline = started + (opts.timeoutMs ?? APP_TEST_RUN_TIMEOUT_MS);
  // Console and network ids share one counter: the last seen id marks where the run began.
  const since = Math.max(
    session.logs.consoleEntries({ limit: 1 })[0]?.id ?? 0,
    session.logs.networkEntries({ limit: 1 })[0]?.id ?? 0,
  );
  const results: AppTestStepResult[] = [];
  const screenshots: AppTestScreenshot[] = [];
  const budget: RunBudget = { inlineBytes: 0 };
  let error: string | undefined;

  const skipped = (index: number, kind: AppTestStep["kind"]): AppTestStepResult => ({
    index,
    kind,
    status: "skipped",
    durationMs: 0,
  });

  try {
    if (url) await withDeadline(session.navigate(url, opts.tabId), deadline - started, "Opening");
  } catch (e) {
    error = clip(e instanceof Error ? e.message : String(e), APP_TEST_DETAIL_LIMIT);
    for (const [index, step] of steps.entries()) results.push(skipped(index, step.kind));
  }

  if (!error) {
    let failed = false;
    for (const [index, step] of steps.entries()) {
      if (failed) {
        results.push(skipped(index, step.kind));
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        results.push({
          index,
          kind: step.kind,
          status: "failed",
          detail: `The run timed out after ${opts.timeoutMs ?? APP_TEST_RUN_TIMEOUT_MS}ms`,
          durationMs: 0,
        });
        failed = true;
        continue;
      }
      const timeout = Math.min(
        ("timeoutMs" in step ? step.timeoutMs : undefined) ?? APP_TEST_STEP_TIMEOUT_MS,
        remaining,
      );
      const stepStart = Date.now();
      try {
        const outcome = await withDeadline(
          runStep(session, by, step, index, opts, since, timeout, budget),
          timeout,
          `Step ${index + 1} (${step.kind})`,
        );
        if (outcome.screenshot) screenshots.push(outcome.screenshot);
        results.push({
          index,
          kind: step.kind,
          status: "passed",
          ...(outcome.detail ? { detail: outcome.detail } : {}),
          durationMs: Date.now() - stepStart,
        });
      } catch (e) {
        failed = true;
        results.push({
          index,
          kind: step.kind,
          status: "failed",
          detail: clip(e instanceof Error ? e.message : String(e), APP_TEST_DETAIL_LIMIT),
          durationMs: Date.now() - stepStart,
        });
      }
    }
  }

  const console = session.logs.consoleEntries({ since, limit: 1_000 });
  const network = session.logs.networkEntries({ since, limit: 1_000 });
  const networkFailures = network
    .filter((e) => e.failure !== null || (e.status !== null && e.status >= 400))
    .slice(-APP_TEST_EVIDENCE_LIMIT)
    .map((e) => ({
      method: e.method,
      url: clip(e.url, APP_TEST_EVIDENCE_TEXT_LIMIT),
      status: e.status,
      failure: e.failure === null ? null : clip(e.failure, APP_TEST_EVIDENCE_TEXT_LIMIT),
    }));
  const failed = results.some((r) => r.status === "failed");
  return {
    state: error ? "error" : failed ? "failed" : "passed",
    steps: results,
    screenshots,
    consoleSummary: {
      total: console.length,
      errors: console.filter((e) => rank(e.level) >= 3).length,
      warnings: console.filter((e) => e.level === "warning").length,
    },
    networkFailures,
    startedAt,
    endedAt: new Date().toISOString(),
    ...(error ? { error } : {}),
  };
}
