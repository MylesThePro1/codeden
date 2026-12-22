import {
  FACTORY_STARTER,
  ForkSessionResponse,
  HandoffSessionResponse,
  StartSessionResponse,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

/**
 * This fork lets an Unrestricted project default reach agent- and factory-started work on
 * purpose (upstream #695 capped it at Full), so forks and hand-offs of that work inherit it.
 */
describe("forks and hand-offs of agent work on an Unrestricted default (#695)", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
    const patched = await h.api("PATCH", `/projects/${h.projectId}`, { autonomy: "unrestricted" });
    expect(patched.status).toBe(200);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("run at the Unrestricted project default", async () => {
    const started = StartSessionResponse.parse(
      (
        await h.api("POST", "/sessions", {
          projectId: h.projectId,
          provider: "fake",
          purpose: "Factory work",
          startedBy: FACTORY_STARTER,
          input: { text: "hello" },
        })
      ).body,
    );
    if (started.status !== "started") throw new Error(started.status);
    const source = started.sessionId;
    await waitUntil(async () =>
      (await h.detail(source)).session.status === "idle" ? true : undefined,
    );

    const fork = ForkSessionResponse.parse(
      (await h.api("POST", `/sessions/${source}/fork`, {})).body,
    );
    const handoff = HandoffSessionResponse.parse(
      (await h.api("POST", `/sessions/${source}/handoff`, { provider: "fake" })).body,
    );
    for (const id of [fork.sessionId, handoff.sessionId]) {
      const { session } = await h.detail(id);
      expect(session.startedBy.kind, id).toBe("user");
      expect(session.autonomy, id).toBe("unrestricted");
    }
  });
});
