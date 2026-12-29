import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The dev server's hot reload re-runs `src/main.tsx` (seen after `src/index.css` and
 * `src/lib/api` changed together). On the second run the old React tree is still live on
 * `#root`, so `createRoot` warns and the second root then throws
 * `NotFoundError: removeChild` into the app's error boundary (#664). The entry must treat
 * a re-run as a hot update and reuse the existing root.
 *
 * The test simulates what Vite does: it evaluates the entry twice against the same
 * `#root` and the same window (a hot update never replaces the page), with the module
 * registry reset between the runs the way a hot update re-fetches changed modules. The
 * mock client (`VITE_CODEDEN_MOCK=1`, dev only) keeps the boots off the network, and fake
 * timers keep the entry's preload timers from pulling the markdown renderer into the test.
 */
vi.stubEnv("VITE_CODEDEN_MOCK", "1");

async function runEntry(): Promise<void> {
  vi.resetModules();
  await import("@/main");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("main.tsx across hot updates", () => {
  it("reuses the React root instead of creating a second one on #root", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    vi.useFakeTimers();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await runEntry(); // first page load
    await runEntry(); // the hot update: the entry body runs again on the same document

    const errors = consoleError.mock.calls.map((c) => String(c[0])).join("\n");
    consoleError.mockRestore();
    expect(errors).toBe("");
  });
});
