import type { BrowserConsoleEntry } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { runAppTest } from "../src/browser/app-test";
import type { BrowserSession } from "../src/browser/session";

/**
 * The step executor over a stub page: which steps run, what a failure records and that the
 * rest are skipped. Real page interactions are the browser engine's own tests' business.
 */
function sessionWith(page: object): BrowserSession {
  return {
    logs: { consoleEntries: () => [], networkEntries: () => [] },
    tabId: () => "t1",
    page: () => page,
    dialogs: { assertNone: () => undefined },
    navigate: async (url: string) => ({ url, status: 200 }),
  } as unknown as BrowserSession;
}

const visible = {
  getByText: () => ({ first: () => ({ waitFor: async () => undefined }) }),
  waitForLoadState: async () => undefined,
};

const TS = "2026-12-15T10:00:00.000Z";

describe("app test executor", () => {
  it("runs every step when they pass", async () => {
    const result = await runAppTest(sessionWith(visible), {}, "http://localhost:5173/", [
      { kind: "goto", url: "http://localhost:5173/" },
      { kind: "assertText", text: "Welcome" },
    ]);
    expect(result.state).toBe("passed");
    expect(result.steps.map((s) => [s.kind, s.status])).toEqual([
      ["goto", "passed"],
      ["assertText", "passed"],
    ]);
  });

  it("stops at the first failure and skips the rest", async () => {
    const page = {
      getByText: () => ({
        first: () => ({
          waitFor: async () => {
            throw new Error("Timeout 15000ms exceeded waiting for text");
          },
        }),
      }),
    };
    const result = await runAppTest(sessionWith(page), {}, undefined, [
      { kind: "assertText", text: "Missing" },
      { kind: "assertText", text: "Later" },
    ]);
    expect(result.state).toBe("failed");
    expect(result.steps[0]).toMatchObject({
      index: 0,
      status: "failed",
      detail: "Timeout 15000ms exceeded waiting for text",
    });
    expect(result.steps[1]).toMatchObject({ index: 1, status: "skipped" });
  });

  it("fails on console errors with bounded evidence", async () => {
    const consoleEntries = Array.from({ length: 30 }, (_, i) => ({
      id: i + 1,
      tabId: "t1",
      level: "error",
      text: `boom ${i}`,
      ts: TS,
    }));
    const session = {
      ...sessionWith(visible),
      logs: { consoleEntries: () => consoleEntries, networkEntries: () => [] },
    } as unknown as BrowserSession;
    const result = await runAppTest(session, {}, undefined, [{ kind: "assertNoConsoleErrors" }]);
    expect(result.state).toBe("failed");
    expect(result.steps[0]?.detail).toContain("30 console errors");
    expect(result.steps[0]?.detail).toContain("… and 20 more");
    expect(result.consoleSummary).toMatchObject({ total: 30, errors: 30 });
  });

  it("waits for the page to settle before judging console errors", async () => {
    const entries: BrowserConsoleEntry[] = [];
    const page = {
      waitForLoadState: async () => {
        entries.push({ id: 1, tabId: "t1", level: "error", text: "late failure", ts: TS });
      },
    };
    const session = {
      logs: { consoleEntries: () => entries, networkEntries: () => [] },
      tabId: () => "t1",
      page: () => page,
      dialogs: { assertNone: () => undefined },
    } as unknown as BrowserSession;
    const result = await runAppTest(session, {}, undefined, [{ kind: "assertNoConsoleErrors" }]);
    expect(result.state).toBe("failed");
    expect(result.steps[0]?.detail).toContain("late failure");
  });

  it("fails on a response at or above the status bound", async () => {
    const network = [
      {
        id: 1,
        tabId: "t1",
        method: "GET",
        url: "http://localhost/api/boom",
        resourceType: "fetch",
        status: 500,
        failure: null,
        ts: TS,
        durationMs: 5,
      },
    ];
    const session = {
      ...sessionWith(visible),
      logs: { consoleEntries: () => [], networkEntries: () => network },
    } as unknown as BrowserSession;
    const result = await runAppTest(session, {}, undefined, [
      { kind: "assertStatusBelow", status: 400 },
      { kind: "assertText", text: "Later" },
    ]);
    expect(result.state).toBe("failed");
    expect(result.steps[0]?.detail).toContain("GET http://localhost/api/boom -> 500");
    expect(result.steps[1]?.status).toBe("skipped");
    expect(result.networkFailures).toEqual([
      { method: "GET", url: "http://localhost/api/boom", status: 500, failure: null },
    ]);
  });

  it("ends error when the opening URL cannot be opened", async () => {
    const session = {
      ...sessionWith(visible),
      navigate: async () => {
        throw new Error("net::ERR_CONNECTION_REFUSED");
      },
    } as unknown as BrowserSession;
    const result = await runAppTest(session, {}, "http://localhost:9/", [
      { kind: "assertText", text: "Welcome" },
    ]);
    expect(result.state).toBe("error");
    expect(result.error).toContain("ERR_CONNECTION_REFUSED");
    expect(result.steps[0]?.status).toBe("skipped");
  });
});
