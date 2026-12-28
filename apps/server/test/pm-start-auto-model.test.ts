import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

let h: Harness;
let pmSessionId: string;

const call = (name: string, args: unknown) =>
  h.server.services.tools.call(name, args, {
    role: "pm",
    sessionId: pmSessionId,
    projectId: h.projectId,
    caller: "mcp",
    signal: new AbortController().signal,
  });

beforeAll(async () => {
  h = await startHarness();
  // A PM session to act as the caller.
  const res = await h.api("POST", "/sessions", {
    projectId: h.projectId,
    provider: "fake",
    role: "pm",
    purpose: "PM",
    input: { text: "plan" },
  });
  pmSessionId = (res.body as { sessionId: string }).sessionId;
  await waitUntil(async () =>
    (await h.detail(pmSessionId)).session.status === "idle" ? true : undefined,
  );
});

afterAll(async () => {
  await h?.close();
});

describe("PM start_session model:auto (#574)", () => {
  it("resolves model:auto through task routing and records start meta", async () => {
    // A rule makes the resolver's choice deterministic (no measured data needed).
    h.server.services.settings.update({
      providers: {
        taskRouting: {
          enabled: true,
          source: "rules",
          rules: [{ task: "feature", model: "fake/fake-2" }],
        },
      },
    });

    const res = await call("start_session", {
      prompt: "Do the thing",
      purpose: "build feature",
      workKey: "request:auto-model-test",
      model: "auto",
    });
    expect(res.isError, res.text).toBe(false);
    const body = JSON.parse(res.text) as {
      status: string;
      sessionId: string;
      modelRoute?: {
        source: string;
        reason: string;
        provider: string;
        model: string | null;
        task: string;
      };
      notice?: string;
    };
    expect(body.status).toBe("started");
    expect(body.modelRoute).toMatchObject({
      task: "feature",
      source: "rule",
      provider: "fake",
      model: "fake-2",
    });
    expect(body.notice).toContain("Auto (measured):");
    expect(body.notice).toContain("rule");

    const detail = await h.detail(body.sessionId);
    expect(detail.session.provider).toBe("fake");
    expect(detail.session.model).toBe("fake-2");
    expect(detail.startMeta?.modelRoute).toMatchObject({
      task: "feature",
      source: "rule",
      reason: body.modelRoute?.reason,
      provider: "fake",
      model: "fake-2",
    });
  });
});
