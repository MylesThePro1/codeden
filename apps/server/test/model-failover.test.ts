import { SessionSnapshot, StartSessionResponse } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { startHarness, waitUntil } from "./support/harness";

/**
 * Issues #2 and #39: a model whose upstream endpoint is down must not be retried forever.
 * The Fake provider is scripted with the exact reported `Endpoint is unavailable` failure;
 * the server retries it a bounded number of times, then moves the work to the next model in
 * the role's list, with a notice naming the full ids.
 */
describe("model failover on an unavailable endpoint", () => {
  it("retries the dead model at most twice, then runs the work on the next model", async () => {
    const h = await startHarness();
    try {
      const saved = await h.api("PATCH", "/settings", {
        providers: {
          agent: {
            provider: "fake",
            model: "fake-1",
            models: [{ provider: "fake", model: "fake-2" }],
          },
        },
      });
      expect(saved.status).toBe(200);

      const started = StartSessionResponse.parse(
        (
          await h.api("POST", "/sessions", {
            projectId: h.projectId,
            provider: "fake",
            model: "fake-1",
            purpose: "Endpoint failover",
            input: { text: "[fail:endpoint] hello" },
          })
        ).body,
      );
      if (started.status !== "started") throw new Error(`not started: ${started.status}`);
      const id = started.sessionId;

      const turns = await waitUntil(async () => {
        const snap = SessionSnapshot.parse((await h.api("GET", `/sessions/${id}/snapshot`)).body);
        const completed = snap.turns.filter(
          (t) => t.model === "fake-2" && t.status === "completed",
        );
        return completed.length > 0 ? snap.turns : undefined;
      });
      // Two bounded retries on the dead model, then the switched model completed.
      expect(turns.filter((t) => t.model === "fake-1").length).toBeLessThanOrEqual(3);
      expect(turns.at(-1)).toMatchObject({ model: "fake-2", status: "completed" });
      expect((await h.detail(id)).session.model).toBe("fake-2");

      const notice = await waitUntil(async () => {
        const snap = SessionSnapshot.parse((await h.api("GET", `/sessions/${id}/snapshot`)).body);
        return snap.items.find(
          (r) =>
            r.item.kind === "notice" &&
            r.item.code === "provider_switch" &&
            (r.item.data as { reason?: string } | undefined)?.reason === "endpoint_unavailable",
        );
      });
      expect(notice.item.kind === "notice" ? notice.item.data : undefined).toMatchObject({
        reason: "endpoint_unavailable",
        from: "fake",
        fromModel: "fake-1",
        to: "fake",
        toModel: "fake-2",
        maxAttempts: 2,
      });
    } finally {
      await h.close();
    }
  }, 120_000);
});
