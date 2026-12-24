import {
  type BrowserDialog,
  type BrowserPageChanges,
  type BrowserTab,
  MAX_FOCUS_TYPE_CHARS,
} from "@codeden/contracts";
import type { Locator, Page } from "playwright-core";
import { CommandError } from "../errors";
import { type ActionResult, act } from "./action";
import { indicate } from "./agent-pointer";
import { failureReason, isTimeout } from "./failure";
import type { BrowserSession } from "./session";
import { normalizeUrl } from "./urls";

/**
 * The tab an agent command acts on, refused while a dialog pauses its page: the page can't
 * answer until the dialog is, so the command would only hang.
 */
export function target(session: BrowserSession, tabId?: string): { tabId: string; page: Page } {
  const id = session.tabId(tabId);
  session.dialogs.assertNone(id);
  return { tabId: id, page: session.page(id) };
}

/** Limits applied to `evaluate` (§12.2 agent tools). */
export interface EvaluateGuard {
  /** When false, `evaluate` is refused. Default true. */
  enabled: boolean;
  timeoutMs: number;
  /** The JSON result is cut to this many characters. */
  maxResultChars: number;
}

export const DEFAULT_EVALUATE_GUARD: EvaluateGuard = {
  enabled: true,
  timeoutMs: 5_000,
  maxResultChars: 20_000,
};

const REF = /^(f\d+)?e\d+$/;

/**
 * Run an action on the element behind a snapshot ref. Fails fast when the ref is not in the
 * latest snapshot instead of waiting for the action timeout, and otherwise says why the action
 * failed (`failureReason`). A `CommandError` the action throws (its own checks) is passed on as
 * it is.
 */
export async function withRef<T>(
  page: Page,
  ref: string,
  action: (locator: Locator) => Promise<T>,
): Promise<T> {
  if (!REF.test(ref)) throw new CommandError("invalid_ref", `Not an element ref: ${ref}`);
  const locator = page.getByRef(ref);
  const started = performance.now();
  try {
    if ((await locator.count()) === 0) {
      throw new CommandError(
        "stale_ref",
        `${ref} is not on the page now. Take a new browser_snapshot and use a ref from it.`,
      );
    }
    return await action(locator);
  } catch (error) {
    if (error instanceof CommandError) throw error;
    const after = isTimeout(error)
      ? ` after ${Math.round((performance.now() - started) / 1000)} s`
      : "";
    throw new CommandError(
      "action_failed",
      `Action on ${ref} failed${after}: ${failureReason(error)}.`,
    );
  }
}

export async function click(
  session: BrowserSession,
  ref: string,
  opts: { tabId?: string; button?: "left" | "middle" | "right"; doubleClick?: boolean } = {},
): Promise<ActionResult> {
  const { tabId, page } = target(session, opts.tabId);
  // `act` waits for the page itself: a slow navigation must not read as a click that failed.
  const options = { noWaitAfter: true, ...(opts.button ? { button: opts.button } : {}) };
  return act(session, tabId, () =>
    withRef(page, ref, async (locator) => {
      await indicate(session, tabId, locator, "click");
      return opts.doubleClick ? locator.dblclick(options) : locator.click(options);
    }),
  );
}

/** Move the pointer onto an element and leave it there. */
export async function hover(
  session: BrowserSession,
  ref: string,
  tabId?: string,
): Promise<ActionResult> {
  const tab = target(session, tabId);
  return act(session, tab.tabId, () =>
    withRef(tab.page, ref, async (locator) => {
      await indicate(session, tab.tabId, locator, "hover");
      await locator.hover();
    }),
  );
}

/**
 * Replace the value of an editable element; `submit` presses Enter afterwards. Without a ref,
 * type the text as key presses into whatever has focus (a canvas editor, a game, a field
 * clicked at coordinates).
 */
export async function type(
  session: BrowserSession,
  ref: string | undefined,
  text: string,
  opts: { tabId?: string; submit?: boolean } = {},
): Promise<ActionResult> {
  const { tabId, page } = target(session, opts.tabId);
  if (ref === undefined) {
    if (text.length > MAX_FOCUS_TYPE_CHARS) {
      throw new CommandError(
        "invalid_text",
        `Without a ref, type at most ${MAX_FOCUS_TYPE_CHARS} characters`,
      );
    }
    return act(session, tabId, async () => {
      try {
        await indicate(session, tabId, page.locator(":focus").first(), "type");
        await page.keyboard.type(text);
        if (opts.submit) await page.keyboard.press("Enter");
      } catch (error) {
        throw new CommandError(
          "action_failed",
          `Typing at the focused element failed: ${failureReason(error)}`,
        );
      }
    });
  }
  return act(session, tabId, () =>
    withRef(page, ref, async (locator) => {
      await indicate(session, tabId, locator, "type");
      await locator.fill(text);
      if (opts.submit) await locator.press("Enter", { noWaitAfter: true });
    }),
  );
}

/** Press a key or chord (`Enter`, `Control+A`) on whatever has focus. */
export async function press(
  session: BrowserSession,
  key: string,
  tabId?: string,
): Promise<ActionResult> {
  const tab = target(session, tabId);
  return act(session, tab.tabId, async () => {
    try {
      await indicate(session, tab.tabId, tab.page.locator(":focus").first(), "press");
      await tab.page.keyboard.press(key);
    } catch (error) {
      throw new CommandError("action_failed", `Could not press ${key}: ${failureReason(error)}`);
    }
  });
}

/**
 * `browser.dialog`: answer dialog `dialogId`, and only that one (`no_dialog` once it closed). An
 * agent then hears what the page did with the answer: what changed, and the `next` dialog if it
 * opened one.
 */
export async function answerDialog(
  session: BrowserSession,
  answer: { dialogId: string; accept: boolean; promptText?: string; by?: "agent" | "viewer" },
): Promise<{ dialog: BrowserDialog; next?: BrowserDialog; changes?: BrowserPageChanges }> {
  const by = answer.by ?? "agent";
  const reply = () =>
    session.dialogs.answer(answer.dialogId, {
      accept: answer.accept,
      promptText: answer.promptText,
      by,
    });
  const open = session.dialogs.list().find((d) => d.dialogId === answer.dialogId);
  // A person in the panel sees what happens next; a dialog that is gone fails in `answer`.
  if (by === "viewer" || !open) return { dialog: await reply() };
  const { dialog: next, changes } = await act(session, open.tabId, reply);
  return { dialog: open, ...(next ? { next } : {}), ...(changes ? { changes } : {}) };
}

/**
 * Run a navigation on `tabId` and wait until the new page settled. The caller names the address,
 * so only the rest of what changed is reported.
 */
async function navigating(
  session: BrowserSession,
  tabId: string,
  navigation: () => Promise<unknown>,
): Promise<ActionResult> {
  const { dialog, changes } = await act(session, tabId, navigation);
  const { url: _url, title: _title, ...rest } = changes ?? {};
  return {
    ...(dialog ? { dialog } : {}),
    ...(Object.keys(rest).length > 0 ? { changes: rest } : {}),
  };
}

/** `browser.navigate`: open `url` in a tab, or in a new one when the last tab was closed. */
export async function navigate(
  session: BrowserSession,
  url: string,
  tabId?: string,
): Promise<ActionResult & { url: string; status: number | null }> {
  normalizeUrl(url);
  if (tabId === undefined && session.listTabs().length === 0) await session.openTab();
  const id = session.tabId(tabId);
  let status: number | null = null;
  const result = await navigating(session, id, async () => {
    ({ status } = await session.navigate(url, id));
  });
  return { url: session.tab(id).url, status, ...result };
}

/** `browser.history`: back, forward, reload or stop. */
export async function history(
  session: BrowserSession,
  action: "back" | "forward" | "reload" | "stop",
  tabId?: string,
): Promise<ActionResult & { url: string }> {
  const id = session.tabId(tabId);
  if (action === "stop") return { url: await session.stop(id) };
  const result = await navigating(session, id, () => session.history(action, id));
  return { url: session.tab(id).url, ...result };
}

/** Open `url` in a new tab, in front. */
export async function openInNewTab(
  session: BrowserSession,
  url: string,
): Promise<ActionResult & { tab: BrowserTab }> {
  // Refused before the tab opens, so a bad address leaves no empty tab behind.
  normalizeUrl(url);
  const { tabId } = await session.openTab();
  const result = await navigate(session, url, tabId);
  const tab = session.tab(tabId);
  return {
    tab,
    ...(result.dialog ? { dialog: result.dialog } : {}),
    ...(result.changes ? { changes: result.changes } : {}),
  };
}

/**
 * Evaluate a JS expression (or function source, which is called) in the tab's page.
 * Guarded: can be disabled, times out, and the JSON result is size-capped.
 */
export async function evaluate(
  session: BrowserSession,
  expression: string,
  guard: EvaluateGuard,
  tabId?: string,
): Promise<{ json: string; truncated: boolean }> {
  if (!guard.enabled) throw new CommandError("forbidden", "evaluate is disabled for this runner");
  const { page } = target(session, tabId);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CommandError("timeout", `evaluate timed out after ${guard.timeoutMs}ms`)),
      guard.timeoutMs,
    );
  });
  try {
    const value: unknown = await Promise.race([evaluateValue(page, expression), timeout]);
    const json = JSON.stringify(value === undefined ? null : value) ?? "null";
    const truncated = json.length > guard.maxResultChars;
    return { json: truncated ? json.slice(0, guard.maxResultChars) : json, truncated };
  } catch (error) {
    if (error instanceof CommandError) throw error;
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new CommandError("evaluate_failed", message ?? "evaluate failed");
  } finally {
    clearTimeout(timer);
  }
}

/** Evaluate an expression; when it yields a function (`() => ...`), call it. CSP-safe. */
async function evaluateValue(page: Page, expression: string): Promise<unknown> {
  const handle = await page.evaluateHandle(expression);
  try {
    return await handle.evaluate((v: unknown) => (typeof v === "function" ? v() : v));
  } finally {
    await handle.dispose().catch(() => undefined);
  }
}

export interface WaitOptions {
  tabId?: string;
  selector?: string;
  text?: string;
  networkIdle?: boolean;
  timeoutMs?: number;
}

/** Wait for exactly one condition; resolves `false` on timeout instead of throwing. */
export async function wait(session: BrowserSession, opts: WaitOptions): Promise<boolean> {
  const conditions = [opts.selector, opts.text, opts.networkIdle ? true : undefined];
  if (conditions.filter((c) => c !== undefined).length !== 1) {
    throw new CommandError("invalid_wait", "Give exactly one of selector, text or networkIdle");
  }
  const { page } = target(session, opts.tabId);
  const timeout = opts.timeoutMs ?? session.timeoutMs;
  try {
    if (opts.selector) await page.locator(opts.selector).first().waitFor({ timeout });
    else if (opts.text) await page.getByText(opts.text).first().waitFor({ timeout });
    else await page.waitForLoadState("networkidle", { timeout });
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return false;
    throw new CommandError("action_failed", error instanceof Error ? error.message : String(error));
  }
}
