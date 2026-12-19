import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CrossProjectChangePreview,
  CrossProjectChangeResult,
  DeleteProjectGroupResponse,
  ProjectGroup,
  ProjectGroupStatus,
  ProjectGroupsResponse,
  SendOnceBatch,
  SendOncePreview,
  StartSessionResponse,
} from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

const code = (body: unknown) => (body as { error?: { code?: string } }).error?.code;

const startedSessionId = (body: unknown) => {
  const started = StartSessionResponse.parse(body);
  if (started.status !== "started") throw new Error(`session not started: ${started.status}`);
  return started.sessionId;
};

/** A second (or third) scripted project: a small git repo the Fake provider can work in. */
async function addGitProject(h: Harness, name: string): Promise<string> {
  const folder = join(h.home, name);
  mkdirSync(folder);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", folder, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(folder, "README.md"), `# ${name}\n`);
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const created = await h.api("POST", "/projects", { source: { type: "local", path: folder } });
  expect(created.status).toBe(201);
  return (created.body as { project: { id: string } }).project.id;
}

describe("project groups end to end (Control page, #34)", () => {
  let h: Harness;
  let p2: string;
  let p3: string;
  let familyId: string;
  let emptyId: string;

  beforeAll(async () => {
    h = await startHarness();
    p2 = await addGitProject(h, "api");
    p3 = await addGitProject(h, "docs-site");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("creates, renames, adds and removes — organisation only", async () => {
    // A duplicated project id in the create is kept once, in order.
    const created = await h.api("POST", "/orchestration/project-groups", {
      name: "Family",
      projectIds: [h.projectId, p2, h.projectId],
    });
    expect(created.status).toBe(201);
    const family = ProjectGroup.parse(created.body);
    familyId = family.id;
    expect(family.projectIds).toEqual([h.projectId, p2]);

    const empty = ProjectGroup.parse(
      (await h.api("POST", "/orchestration/project-groups", { name: "Other" })).body,
    );
    emptyId = empty.id;
    expect(empty.projectIds).toEqual([]);

    // Names are unique ignoring case; unknown projects are refused.
    const dupe = await h.api("POST", "/orchestration/project-groups", { name: "family" });
    expect(dupe.status).toBe(409);
    expect(code(dupe.body)).toBe("group_name_exists");
    const unknown = await h.api("POST", "/orchestration/project-groups", {
      name: "Nope",
      projectIds: ["no-such-project"],
    });
    expect(unknown.status).toBe(404);
    expect(code(unknown.body)).toBe("project_not_found");

    // Rename; renaming onto another group's name is refused.
    const renamed = ProjectGroup.parse(
      (
        await h.api("PATCH", `/orchestration/project-groups/${familyId}`, {
          name: "Storefront family",
        })
      ).body,
    );
    expect(renamed.name).toBe("Storefront family");
    const clash = await h.api("PATCH", `/orchestration/project-groups/${familyId}`, {
      name: "OTHER",
    });
    expect(clash.status).toBe(409);

    // Add a project; adding it again changes nothing (no second event).
    const added = ProjectGroup.parse(
      (
        await h.api("POST", `/orchestration/project-groups/${familyId}/projects`, {
          projectId: p3,
        })
      ).body,
    );
    expect(added.projectIds).toEqual([h.projectId, p2, p3]);
    const updatesBefore = h.server.services.store
      .listAfter(0, 10_000)
      .filter((e) => e.type === "project_group.updated").length;
    const again = ProjectGroup.parse(
      (
        await h.api("POST", `/orchestration/project-groups/${familyId}/projects`, {
          projectId: p3,
        })
      ).body,
    );
    expect(again.projectIds).toEqual([h.projectId, p2, p3]);
    expect(
      h.server.services.store.listAfter(0, 10_000).filter((e) => e.type === "project_group.updated")
        .length,
    ).toBe(updatesBefore);

    // Remove it again; removing a non-member changes nothing.
    const removed = ProjectGroup.parse(
      (await h.api("DELETE", `/orchestration/project-groups/${familyId}/projects/${p3}`)).body,
    );
    expect(removed.projectIds).toEqual([h.projectId, p2]);
    const removedAgain = ProjectGroup.parse(
      (await h.api("DELETE", `/orchestration/project-groups/${familyId}/projects/${p3}`)).body,
    );
    expect(removedAgain.projectIds).toEqual([h.projectId, p2]);

    // Deleting a group deletes the group only.
    const temp = ProjectGroup.parse(
      (await h.api("POST", "/orchestration/project-groups", { name: "Temporary" })).body,
    );
    const deleted = DeleteProjectGroupResponse.parse(
      (await h.api("DELETE", `/orchestration/project-groups/${temp.id}`)).body,
    );
    expect(deleted).toEqual({ groupId: temp.id, deleted: true });
    expect((await h.api("GET", `/orchestration/project-groups/${temp.id}`)).status).toBe(404);

    const listed = ProjectGroupsResponse.parse(
      (await h.api("GET", "/orchestration/project-groups")).body,
    );
    expect(listed.groups.map((g) => g.id)).toContain(familyId);
    expect(listed.groups.map((g) => g.id)).not.toContain(temp.id);
    expect((await h.api("GET", "/orchestration/project-groups/nope")).status).toBe(404);
    expect(code((await h.api("GET", "/orchestration/project-groups/nope")).body)).toBe(
      "group_not_found",
    );
  });

  it("shows the group's projects together with status and needs-you", async () => {
    // A session waiting on an approval in the first project: needs-you there, not in the second.
    const started = await h.api("POST", "/sessions", {
      projectId: h.projectId,
      provider: "fake",
      purpose: "Group status hold",
      input: { text: "hold [approval]" },
    });
    const heldId = startedSessionId(started.body);
    await waitUntil(async () =>
      (await h.detail(heldId)).session.status === "waiting" ? true : undefined,
    );

    const view = ProjectGroupStatus.parse(
      (await h.api("GET", `/orchestration/project-groups/${familyId}/status`)).body,
    );
    expect(view.projects.map((p) => p.projectId)).toEqual([h.projectId, p2]);
    const first = view.projects[0];
    const second = view.projects[1];
    expect(first?.status?.project.id).toBe(h.projectId);
    expect(first?.needsYouCount).toBeGreaterThanOrEqual(1);
    expect(first?.status?.inbox.open).toBe(first?.needsYouCount);
    expect(first?.status?.running.some((w) => w.sessionId === heldId)).toBe(true);
    expect(second?.needsYouCount).toBe(0);
    expect(view.needsYouCount).toBe(first?.needsYouCount);
    expect(view.workingCount).toBeGreaterThanOrEqual(1);

    await h.api("POST", `/sessions/${heldId}/stop`);
    await waitUntil(async () =>
      (await h.detail(heldId)).session.status === "stopped" ? true : undefined,
    );
  });

  it("removing a project from the group deletes no work, sessions or history in it", async () => {
    const started = await h.api("POST", "/sessions", {
      projectId: p2,
      provider: "fake",
      purpose: "History keeper",
      input: { text: "hello history" },
    });
    const sessionId = startedSessionId(started.body);
    await waitUntil(async () =>
      (await h.detail(sessionId)).session.status === "idle" ? true : undefined,
    );
    const beforeDetail = await h.detail(sessionId);
    const beforeEvents = h.server.services.store
      .listAfter(0, 10_000)
      .filter((e) => e.sessionId === sessionId).length;
    expect(beforeEvents).toBeGreaterThan(0);

    const after = ProjectGroup.parse(
      (await h.api("DELETE", `/orchestration/project-groups/${familyId}/projects/${p2}`)).body,
    );
    expect(after.projectIds).toEqual([h.projectId]);

    // The project itself is still there, with its session and their history intact.
    const project = await h.api("GET", `/projects/${p2}`);
    expect(project.status).toBe(200);
    expect((project.body as { id: string }).id).toBe(p2);
    const afterDetail = await h.detail(sessionId);
    expect(afterDetail.session.id).toBe(sessionId);
    expect(afterDetail.session.projectId).toBe(p2);
    expect(afterDetail.session.status).toBe(beforeDetail.session.status);
    expect(
      h.server.services.store.listAfter(0, 10_000).filter((e) => e.sessionId === sessionId).length,
    ).toBe(beforeEvents);

    // Put it back for the cross-project test (adding is idempotent).
    await h.api("POST", `/orchestration/project-groups/${familyId}/projects`, { projectId: p2 });
  });

  it("plans a cross-project change from the group and tracks each part to done", async () => {
    const brief = "Update the shared header and bump the shared version";
    const planned = CrossProjectChangePreview.parse(
      (
        await h.api(
          "POST",
          `/orchestration/project-groups/${familyId}/cross-project-change/preview`,
          {
            brief,
          },
        )
      ).body,
    );
    expect(planned.groupId).toBe(familyId);
    expect(planned.preview.groupId).toBe(familyId);
    // One brief in, one part per project in the group out, in group order.
    expect(planned.preview.parts.map((p) => p.projectId)).toEqual([h.projectId, p2]);
    expect(planned.preview.parts.every((p) => p.assigned && p.text === brief)).toBe(true);

    // Edit one part before sending, as the Control page now does: save the edits through the
    // preview update, which re-derives each part's title from its edited text.
    const editedText = `${brief} (storefront note)`;
    const saved = SendOncePreview.parse(
      (
        await h.api(
          "PATCH",
          `/orchestration/orchestrator/preview-send-once/${planned.preview.id}`,
          {
            parts: planned.preview.parts.map((part, i) =>
              i === 0 ? { ...part, text: editedText } : part,
            ),
          },
        )
      ).body,
    );
    expect(saved.groupId).toBe(familyId);
    expect(saved.parts[0]?.text).toBe(editedText);
    expect(saved.parts[0]?.title).toBe(editedText);
    const parts = saved.parts.map(({ assigned: _a, reason: _r, ...part }) => part);
    const sent = await h.api(
      "POST",
      `/orchestration/project-groups/${familyId}/cross-project-change`,
      { previewId: saved.id, parts },
    );
    expect(sent.status).toBe(200);
    const result = CrossProjectChangeResult.parse(sent.body);
    // The edited title, not the preview's original one, is what the part is tracked and titled by.
    expect(result.items[0]?.title).toBe(editedText);
    expect(result.items[1]?.title).toBe(brief);
    expect(result.groupId).toBe(familyId);
    expect(result.items).toHaveLength(2);
    expect(result.unassigned).toHaveLength(0);
    for (const item of result.items) {
      expect(item.sessionId).toBeTruthy();
      expect(item.link).toBe(`/sessions/${item.sessionId}`);
    }

    // Each part is followed until done, under the group's tracked batch.
    const done = await waitUntil(async () => {
      const batch = SendOnceBatch.parse(
        (await h.api("GET", `/orchestration/orchestrator/send-once/${result.batchId}`)).body,
      );
      return batch.items.every((item) => item.done) ? batch : undefined;
    });
    expect(done.groupId).toBe(familyId);
    expect(done.items.map((i) => i.status)).toEqual(["idle", "idle"]);
    expect(done.items.map((i) => i.projectId)).toEqual([h.projectId, p2]);
    for (const item of done.items) {
      if (!item.sessionId) throw new Error("a cross-project part has no session");
      const detail = await h.detail(item.sessionId);
      expect(detail.session.projectId).toBe(item.projectId);
      expect(detail.session.purpose).toContain(item.title?.slice(0, 30) ?? "");
    }

    // The group's together view lists the change it sent.
    const view = ProjectGroupStatus.parse(
      (await h.api("GET", `/orchestration/project-groups/${familyId}/status`)).body,
    );
    expect(view.crossProjectBatches[0]?.id).toBe(result.batchId);
    expect(view.crossProjectBatches[0]?.groupId).toBe(familyId);
  });

  it("refuses cross-project parts outside the group and previews of an empty group", async () => {
    // An empty group has nothing to send a brief to.
    const emptyPreview = await h.api(
      "POST",
      `/orchestration/project-groups/${emptyId}/cross-project-change/preview`,
      { brief: "Anything" },
    );
    expect(emptyPreview.status).toBe(400);
    expect(code(emptyPreview.body)).toBe("group_has_no_projects");

    const planned = CrossProjectChangePreview.parse(
      (
        await h.api(
          "POST",
          `/orchestration/project-groups/${familyId}/cross-project-change/preview`,
          {
            brief: "Sneak a part elsewhere",
          },
        )
      ).body,
    );
    const outsider = await h.api(
      "POST",
      `/orchestration/project-groups/${familyId}/cross-project-change`,
      {
        previewId: planned.preview.id,
        parts: planned.preview.parts.map((part, i) =>
          i === 0
            ? {
                id: part.id,
                projectId: p3,
                projectName: "docs-site",
                text: part.text,
                title: part.title,
              }
            : {
                id: part.id,
                projectId: part.projectId,
                projectName: part.projectName,
                text: part.text,
                title: part.title,
              },
        ),
      },
    );
    expect(outsider.status).toBe(400);
    expect(code(outsider.body)).toBe("project_not_in_group");

    // A plain Send once preview was not planned from this group.
    const plain = SendOncePreview.parse(
      (await h.api("POST", "/orchestration/orchestrator/preview-send-once", { text: "plain part" }))
        .body,
    );
    const wrongPreview = await h.api(
      "POST",
      `/orchestration/project-groups/${familyId}/cross-project-change`,
      {
        previewId: plain.id,
        parts: [{ id: plain.parts[0]?.id, projectId: h.projectId, text: "plain part" }],
      },
    );
    expect(wrongPreview.status).toBe(400);
    expect(code(wrongPreview.body)).toBe("preview_not_for_group");
  });

  it("refuses a non-member part sent through the plain send-once endpoint, without consuming the preview", async () => {
    const planned = CrossProjectChangePreview.parse(
      (
        await h.api(
          "POST",
          `/orchestration/project-groups/${familyId}/cross-project-change/preview`,
          { brief: "Sent the plain way" },
        )
      ).body,
    );
    const batchesBefore = h.server.services.store
      .listAfter(0, 10_000)
      .filter((e) => e.type === "send_once.sent").length;

    // The same preview, sent through POST /orchestrator/send-once with a part reassigned to a
    // project outside the group: refused, and no batch is recorded for it.
    const bypass = await h.api("POST", "/orchestration/orchestrator/send-once", {
      previewId: planned.preview.id,
      parts: [
        {
          id: planned.preview.parts[0]?.id,
          projectId: p3,
          projectName: "docs-site",
          text: "Sent the plain way",
          title: "Sent the plain way",
        },
      ],
    });
    expect(bypass.status).toBe(400);
    expect(code(bypass.body)).toBe("project_not_in_group");
    expect(
      h.server.services.store.listAfter(0, 10_000).filter((e) => e.type === "send_once.sent")
        .length,
    ).toBe(batchesBefore);

    // The preview was not consumed: sending a member part through the group endpoint works.
    const memberPart = planned.preview.parts[0];
    if (!memberPart) throw new Error("preview has no parts");
    const sent = await h.api(
      "POST",
      `/orchestration/project-groups/${familyId}/cross-project-change`,
      {
        previewId: planned.preview.id,
        parts: [
          {
            id: memberPart.id,
            projectId: memberPart.projectId,
            projectName: memberPart.projectName,
            text: memberPart.text,
            title: memberPart.title,
          },
        ],
      },
    );
    expect(sent.status).toBe(200);
    expect(CrossProjectChangeResult.parse(sent.body).items).toHaveLength(1);

    // A member part through the plain endpoint still works — and its batch keeps the group.
    const planned2 = CrossProjectChangePreview.parse(
      (
        await h.api(
          "POST",
          `/orchestration/project-groups/${familyId}/cross-project-change/preview`,
          { brief: "Member the plain way" },
        )
      ).body,
    );
    const plainMember = await h.api("POST", "/orchestration/orchestrator/send-once", {
      previewId: planned2.preview.id,
      parts: planned2.preview.parts.map((part) => ({
        id: part.id,
        projectId: part.projectId,
        projectName: part.projectName,
        text: part.text,
        title: part.title,
      })),
    });
    expect(plainMember.status).toBe(200);
    const result = plainMember.body as { batchId: string };
    const batch = SendOnceBatch.parse(
      (await h.api("GET", `/orchestration/orchestrator/send-once/${result.batchId}`)).body,
    );
    expect(batch.groupId).toBe(familyId);
    expect(batch.items.map((i) => i.projectId)).toEqual([h.projectId, p2]);
  });

  it("keeps an archived project in the group, marked archived, and sends it no part", async () => {
    await h.api("POST", `/orchestration/project-groups/${familyId}/projects`, { projectId: p3 });
    const archived = await h.api("DELETE", `/projects/${p3}`);
    expect(archived.status).toBe(200);

    // Still in the group and in its together view, marked archived with its status.
    const view = ProjectGroupStatus.parse(
      (await h.api("GET", `/orchestration/project-groups/${familyId}/status`)).body,
    );
    expect(view.projects.map((p) => p.projectId)).toEqual([h.projectId, p2, p3]);
    const entry = view.projects.find((p) => p.projectId === p3);
    expect(entry?.archivedAt).toBeTruthy();
    expect(entry?.status?.project.id).toBe(p3);

    // A cross-project preview makes parts only for the group's active projects.
    const planned = CrossProjectChangePreview.parse(
      (
        await h.api(
          "POST",
          `/orchestration/project-groups/${familyId}/cross-project-change/preview`,
          { brief: "After archival" },
        )
      ).body,
    );
    expect(planned.preview.parts.map((p) => p.projectId)).toEqual([h.projectId, p2]);

    // An archived project cannot be added to a group.
    const addArchived = await h.api("POST", `/orchestration/project-groups/${emptyId}/projects`, {
      projectId: p3,
    });
    expect(addArchived.status).toBe(400);
    expect(code(addArchived.body)).toBe("project_archived");
  });
});
