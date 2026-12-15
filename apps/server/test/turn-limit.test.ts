import { Settings, StartSessionResponse } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

/**
 * The global turn limit: at most `settings.sessions.maxActiveTurns` agent turns run at once
 * across every project. The orchestrator and project managers are outside it. A turn that has
 * to wait says why and where it is in line, and starts once a slot frees.
 */
describe("global turn limit", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const start = async (text: string) =>
    StartSessionResponse.parse(
      (
        await h.api("POST", "/sessions", {
          projectId: h.projectId,
          provider: "fake",
          purpose: `Turn limit probe ${text}`,
          input: { text },
        })
      ).body,
    );

  it("is a setting, with Automatic as the default", async () => {
    expect(Settings.parse({}).sessions.maxActiveTurns).toBe("auto");
    const res = await h.api("PATCH", "/settings", { sessions: { maxActiveTurns: 1 } });
    expect(Settings.parse(res.body).sessions.maxActiveTurns).toBe(1);
  }, 120_000);

  it("holds the next turn, says why and its place, and starts it when a slot frees", async () => {
    await h.api("PATCH", "/settings", { sessions: { maxActiveTurns: 1 } });

    const first = await start("[approval] hold the only slot");
    expect(first.status).toBe("started");
    if (first.status !== "started") return;
    await waitUntil(
      async () => (await h.detail(first.sessionId)).session.status === "waiting",
      60_000,
    );

    const second = await start("the turn that has to wait");
    expect(second.status).toBe("queued");
    if (second.status !== "queued") return;
    const waiting = (await h.detail(second.sessionId)).session;
    expect(waiting.status).toBe("queued");
    expect(waiting.workspace?.waiting?.reason).toMatch(/Waiting for a free turn/);
    expect(waiting.workspace?.waiting?.reason).toMatch(/1st in line/);

    await h.api("POST", `/sessions/${first.sessionId}/interrupt`);
    await waitUntil(async () => {
      const status = (await h.detail(second.sessionId)).session.status;
      return status === "idle" || status === "running" ? true : undefined;
    }, 60_000);
  }, 120_000);
});
