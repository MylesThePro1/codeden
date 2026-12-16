import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  SendOnceBatch,
  SendOnceBatchesResponse,
  SendOncePreview,
  SendOnceResult,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { splitInstruction } from "../src/services/orchestration/send-once";
import { type Harness, startHarness, waitUntil } from "./support/harness";

describe("send once: split an instruction per project", () => {
  const projects = [
    { id: "p1", name: "Storefront" },
    { id: "p2", name: "Backend" },
  ];

  it("assigns each segment to the project it names and merges consecutive ones", () => {
    const parts = splitInstruction(
      "Storefront: fix the checkout button. Backend: add a retry. Also write release notes for Storefront.",
      projects,
    );
    expect(parts.map((p) => p.projectId)).toEqual(["p1", "p2", "p1"]);
    expect(parts[0]?.text).toContain("checkout button");
    expect(parts[1]?.text).toContain("retry");
  });

  it("keeps unnamed segments unassigned, and merges them together", () => {
    const parts = splitInstruction(
      "Backend: add a retry.\nWrite the docs.\nUpdate the changelog.",
      [...projects],
    );
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({ projectId: "p2", assigned: true });
    expect(parts[1]).toMatchObject({ projectId: null, assigned: false });
    expect(parts[1]?.text).toBe("Write the docs.\nUpdate the changelog.");
  });

  it("sends everything to the only project when no project is named", () => {
    const parts = splitInstruction("Fix the login bug and add a test", [
      { id: "p1", name: "Storefront" },
    ]);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ projectId: "p1", text: "Fix the login bug and add a test" });
  });

  it("leaves the whole instruction unassigned when several projects exist and none is named", () => {
    const parts = splitInstruction("Fix the login bug", projects);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ projectId: null, assigned: false });
  });

  it("matches whole words only, longest name first", () => {
    const parts = splitInstruction("API gateway timeouts in API Gateway", [
      { id: "a", name: "API" },
      { id: "b", name: "API Gateway" },
    ]);
    expect(parts[0]?.projectId).toBe("b");
  });
});

describe("send once end to end (Control page)", () => {
  let h: Harness;
  let secondProjectId: string;

  beforeAll(async () => {
    h = await startHarness();
    const folder = join(h.home, "api");
    mkdirSync(folder);
    const created = await h.api("POST", "/projects", {
      source: { type: "local", path: folder },
    });
    secondProjectId = (created.body as { project: { id: string } }).project.id;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("previews, edits, sends tracked parts and follows them until done", async () => {
    const text = "repo: update the README with setup steps\napi: add a health endpoint";
    const previewed = await h.api("POST", "/orchestration/orchestrator/preview-send-once", {
      text,
    });
    expect(previewed.status).toBe(200);
    const preview = SendOncePreview.parse(previewed.body);
    expect(preview.parts).toHaveLength(2);
    expect(preview.parts[0]?.projectId).toBe(h.projectId);
    expect(preview.parts[1]?.projectId).toBe(secondProjectId);
    expect(preview.parts.every((p) => p.assigned)).toBe(true);

    // Edit before send: rewrite one part and reassign the other one.
    const edited = preview.parts.map((part, i) =>
      i === 0
        ? { ...part, text: "update the README with the release steps" }
        : { ...part, projectId: h.projectId, projectName: "repo" },
    );
    const saved = await h.api(
      "PATCH",
      `/orchestration/orchestrator/preview-send-once/${preview.id}`,
      { parts: edited },
    );
    expect(saved.status).toBe(200);
    const preview2 = SendOncePreview.parse(saved.body);
    expect(preview2.parts[0]?.text).toContain("release steps");
    expect(preview2.parts[1]?.projectId).toBe(h.projectId);

    const sent = await h.api("POST", "/orchestration/orchestrator/send-once", {
      previewId: preview2.id,
      parts: preview2.parts.map(({ assigned: _a, reason: _r, ...part }) => part),
    });
    expect(sent.status).toBe(200);
    const result = SendOnceResult.parse(sent.body);
    expect(result.items).toHaveLength(2);
    expect(result.unassigned).toHaveLength(0);
    for (const item of result.items) {
      expect(item.sessionId).toBeTruthy();
      expect(item.link).toBe(`/sessions/${item.sessionId}`);
      expect(item.error).toBeNull();
    }

    // Tracking: one batch, durable in the event log and the projection, status per part.
    const events = h.server.services.store
      .listAfter(0, 10_000)
      .filter((e) => e.type === "send_once.sent");
    expect(events).toHaveLength(1);
    const listed = SendOnceBatchesResponse.parse(
      (await h.api("GET", "/orchestration/orchestrator/send-once")).body,
    );
    expect(listed.batches[0]?.id).toBe(result.batchId);
    expect(listed.batches[0]?.items).toHaveLength(2);

    const done = await waitUntil(async () => {
      const res = await h.api("GET", `/orchestration/orchestrator/send-once/${result.batchId}`);
      const batch = SendOnceBatch.parse(res.body);
      return batch.items.every((item) => item.done) ? batch : undefined;
    });
    expect(done.items.map((i) => i.status)).toEqual(["idle", "idle"]);
    // Each part's session is real and openable.
    for (const item of done.items) {
      if (!item.sessionId) throw new Error("a sent part has no session");
      const detail = await h.detail(item.sessionId);
      expect(detail.session.projectId).toBe(h.projectId);
      expect(detail.session.purpose).toContain(item.title?.split(":")[0] ?? "");
    }
  });

  it("reports parts with no project instead of starting them", async () => {
    const preview = SendOncePreview.parse(
      (
        await h.api("POST", "/orchestration/orchestrator/preview-send-once", {
          text: "something for nobody in particular",
        })
      ).body,
    );
    expect(preview.parts[0]?.assigned).toBe(false);
    const result = SendOnceResult.parse(
      (
        await h.api("POST", "/orchestration/orchestrator/send-once", {
          previewId: preview.id,
          parts: preview.parts.map(({ assigned: _a, reason: _r, ...part }) => part),
        })
      ).body,
    );
    expect(result.items).toHaveLength(0);
    expect(result.unassigned[0]).toMatchObject({ text: "something for nobody in particular" });
    // A preview is sent once.
    const again = await h.api("POST", "/orchestration/orchestrator/send-once", {
      previewId: preview.id,
      parts: [{ id: "x", projectId: h.projectId, text: "x" }],
    });
    expect(again.status).toBe(404);
  });

  it("keeps a conflicted part's status when the conflicting session moves on", async () => {
    // Work already running with the key the part will derive from its title.
    const existing = await h.api("POST", "/sessions", {
      projectId: h.projectId,
      provider: "fake",
      workKey: "request:conflict-part",
      purpose: "Conflict part",
      title: "Conflict part",
      input: { text: "hold [approval]" },
    });
    const existingId = (existing.body as { sessionId: string }).sessionId;
    await waitUntil(async () => {
      const d = await h.detail(existingId);
      return d.session.status === "waiting" ? d : undefined;
    });

    const preview = SendOncePreview.parse(
      (
        await h.api("POST", "/orchestration/orchestrator/preview-send-once", {
          text: "Conflict part",
        })
      ).body,
    );
    // The title is the work key's source: "Conflict part" derives request:conflict-part.
    const result = SendOnceResult.parse(
      (
        await h.api("POST", "/orchestration/orchestrator/send-once", {
          previewId: preview.id,
          parts: [
            {
              id: preview.parts[0]?.id ?? "conflict-part",
              projectId: h.projectId,
              projectName: "repo",
              text: "Conflict part",
              title: "Conflict part",
            },
          ],
        })
      ).body,
    );
    expect(result.items[0]).toMatchObject({
      status: "conflict",
      done: true,
      sessionId: existingId,
      link: `/sessions/${existingId}`,
    });

    // The other session finishes: the part still reads conflict, never its session's status.
    await h.api("POST", `/sessions/${existingId}/stop`);
    await waitUntil(async () => {
      const d = await h.detail(existingId);
      return d.session.status === "stopped" ? d : undefined;
    });
    const batch = SendOnceBatch.parse(
      (await h.api("GET", `/orchestration/orchestrator/send-once/${result.batchId}`)).body,
    );
    expect(batch.items[0]).toMatchObject({ status: "conflict", done: true });
  });
});
