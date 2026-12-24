import { mkdir, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute } from "node:path";
import { SCREENSHOT_INLINE_MAX_BYTES } from "@codeden/contracts";
import type { Page } from "playwright-core";
import { CommandError } from "../errors";
import { target, withRef } from "./agent";
import { clearPointer } from "./agent-pointer";
import { pngSize } from "./images";
import type { BrowserSession } from "./session";

export interface ScreenshotResult {
  /** Where it was written, when a path was given. */
  path?: string;
  /** The PNG as base64, when no path was given. */
  data?: string;
  width: number;
  height: number;
  bytes: number;
  /** The top of a page taller than `previewHeight`. */
  preview?: { data: string; width: number; height: number };
}

/**
 * PNG of the viewport, the full page, or one element (`ref`): written to an absolute `path`, or
 * without one returned as base64 `data` (a server that doesn't share this disk, at most
 * `SCREENSHOT_INLINE_MAX_BYTES`). The viewport is whatever the panel sized it to; images are in
 * CSS pixels (`scale: "css"`), so a HiDPI viewer doesn't double what the agent gets back.
 */
export async function screenshot(
  session: BrowserSession,
  path: string | undefined,
  opts: { tabId?: string; fullPage?: boolean; ref?: string; previewHeight?: number } = {},
): Promise<ScreenshotResult> {
  if (path !== undefined && !isAbsolute(path)) {
    throw new CommandError("invalid_path", "Screenshot path must be absolute");
  }
  if (path !== undefined && extname(path).toLowerCase() !== ".png") {
    throw new CommandError("invalid_path", "Screenshot path must end in .png");
  }
  const { page, tabId } = target(session, opts.tabId);
  await clearPointer(session, tabId);
  const ref = opts.ref;
  const options = { type: "png", scale: "css", timeout: session.timeoutMs } as const;
  const fullPage = !ref && opts.fullPage === true;
  const buffer = ref
    ? await withRef(page, ref, (locator) => locator.screenshot(options))
    : await page.screenshot({ ...options, fullPage });
  const size = pngSize(buffer);
  if (!size) throw new CommandError("action_failed", "Screenshot is not a valid PNG");
  const tall =
    fullPage && opts.previewHeight !== undefined && size.height > opts.previewHeight
      ? { width: size.width, height: opts.previewHeight }
      : undefined;
  // What travels in one answer is bounded: the preview gives way to the picture itself.
  const room = SCREENSHOT_INLINE_MAX_BYTES - (path === undefined ? buffer.length : 0);
  const top = tall ? await pageTop(page, tall, session.timeoutMs) : undefined;
  const preview =
    tall && top && top.length <= room ? { data: top.toString("base64"), ...tall } : null;
  const result = { ...size, bytes: buffer.length, ...(preview ? { preview } : {}) };
  if (path === undefined) {
    if (buffer.length > SCREENSHOT_INLINE_MAX_BYTES) {
      throw new CommandError(
        "too_large",
        "The screenshot is too large to send; take a viewport or element screenshot instead",
      );
    }
    return { data: buffer.toString("base64"), ...result };
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buffer);
  return { path, ...result };
}

/** The first `height` pixels of the page. A page that changed meanwhile just has no preview. */
async function pageTop(
  page: Page,
  { width, height }: { width: number; height: number },
  timeout: number,
): Promise<Buffer | undefined> {
  const clip = { x: 0, y: 0, width, height };
  return page
    .screenshot({ type: "png", scale: "css", timeout, fullPage: true, clip })
    .catch(() => undefined);
}
