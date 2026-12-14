import { describe, expect, it } from "vitest";
// @ts-expect-error: plain .mjs build config without type declarations
import config from "../electron-builder.config.mjs";

/**
 * The update feeds the packaged app is built with: electron-builder writes them into
 * `resources/app-update.yml`, and electron-updater reads that file at runtime.
 */
function updateFeeds(): Array<Record<string, unknown>> {
  const publish = (config as { publish?: unknown }).publish;
  if (!publish) return [];
  return (Array.isArray(publish) ? publish : [publish]) as Array<Record<string, unknown>>;
}

describe("desktop update channel", () => {
  it("checks our releases, not the official CodeDen feed", () => {
    const official = updateFeeds().filter(
      (feed) =>
        feed.provider === "github" && feed.owner === "leonvanzyl" && feed.repo === "codeden",
    );
    expect(official).toEqual([]);
  });
});
