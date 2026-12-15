import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OpenCodeServer } from "../src/opencode/server";

const fakeOpenCode = {
  kind: "node-script" as const,
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-opencode", "opencode.mjs"),
};

afterEach(() => {
  delete process.env.FAKE_OPENCODE_START_DELAY_MS;
});

// Issue #5: on a loaded machine `opencode serve` can print its URL after the start limit. That
// must not fail the session: the start is retried once with a longer limit.
describe("OpenCode slow start", () => {
  it("retries a start slower than the limit instead of failing it", async () => {
    process.env.FAKE_OPENCODE_START_DELAY_MS = "150";
    const dir = mkdtempSync(join(tmpdir(), "codeden-opencode-slow-"));
    const server = await OpenCodeServer.start(fakeOpenCode, { cwd: dir, startTimeoutMs: 100 });
    try {
      expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    } finally {
      await server.close();
    }
  }, 10_000);
});
