import { readFileSync } from "node:fs";
import { isNewerVersion } from "@codeden/contracts";
import { describe, expect, it } from "vitest";

/**
 * This build must never update itself from the official CodeDen releases: installing it over
 * our version would replace our changes with the upstream app.
 */
async function publishTarget() {
  const config = (
    (await import("../electron-builder.config.mjs")) as unknown as {
      default: { publish: Array<{ provider: string; owner?: string; repo?: string }> };
    }
  ).default;
  return config.publish[0]!;
}

describe("the update feed of this build", () => {
  it("checks our own releases, not the official CodeDen feed", async () => {
    const publish = await publishTarget();
    expect(publish.provider).toBe("github");
    expect(`${publish.owner}/${publish.repo}`).toBe("MylesThePro1/codeden");
  });

  it("shows a version that marks it as ours", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+-mine\.\d+$/);
  });

  it("orders -mine.N versions like the updater does", () => {
    // Numeric identifiers compare as numbers, not strings, and a newer base wins.
    expect(isNewerVersion("0.13.2-mine.2", "0.13.2-mine.1")).toBe(true);
    expect(isNewerVersion("0.13.2-mine.10", "0.13.2-mine.9")).toBe(true);
    expect(isNewerVersion("0.13.3-mine.1", "0.13.2-mine.9")).toBe(true);
    expect(isNewerVersion("0.13.2-mine.1", "0.13.2-mine.1")).toBe(false);
  });
});
