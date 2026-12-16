import { describe, expect, it } from "vitest";
import {
  AddProjectToGroupRequest,
  CreateProjectGroupRequest,
  CrossProjectChangePreview,
  CrossProjectChangeRequest,
  CrossProjectChangeResult,
  DeleteProjectGroupResponse,
  EventEnvelope,
  PreviewCrossProjectChangeRequest,
  ProjectGroup,
  ProjectGroupStatus,
  ProjectGroupsResponse,
  SendOnceBatch,
  SendOncePreview,
  UpdateProjectGroupRequest,
} from "../src";
import { ts } from "./fixtures";

const group = {
  id: "pg1",
  name: "Storefront family",
  projectIds: ["p1", "p2"],
  createdAt: ts,
  updatedAt: ts,
};

const part = {
  id: "part1",
  projectId: "p1",
  projectName: "Storefront",
  text: "Update the shared header",
  title: "Update the shared header",
  assigned: true,
  reason: null,
};

describe("project group contracts (#34)", () => {
  it("round-trips a group and rejects a project listed twice", () => {
    expect(ProjectGroup.parse(group)).toEqual(group);
    expect(ProjectGroup.parse(JSON.parse(JSON.stringify(group)))).toEqual(group);
    expect(() => ProjectGroup.parse({ ...group, projectIds: ["p1", "p1"] })).toThrow();
    expect(() => ProjectGroup.parse({ ...group, name: "  " })).toThrow();
    expect(() => ProjectGroup.parse({ ...group, projectIds: "p1" })).toThrow();
  });

  it("validates create, rename and add requests", () => {
    expect(CreateProjectGroupRequest.parse({ name: "  Family  " })).toEqual({
      name: "Family",
      projectIds: [],
    });
    expect(
      CreateProjectGroupRequest.parse({ name: "Family", projectIds: ["p1", "p2"] }).projectIds,
    ).toEqual(["p1", "p2"]);
    expect(() => CreateProjectGroupRequest.parse({ name: "" })).toThrow();
    expect(() => CreateProjectGroupRequest.parse({ projectIds: [] })).toThrow();

    expect(UpdateProjectGroupRequest.parse({ name: "Renamed" })).toEqual({ name: "Renamed" });
    expect(() => UpdateProjectGroupRequest.parse({})).toThrow();
    expect(() => UpdateProjectGroupRequest.parse({ name: " " })).toThrow();

    expect(AddProjectToGroupRequest.parse({ projectId: "p3" })).toEqual({ projectId: "p3" });
    expect(() => AddProjectToGroupRequest.parse({})).toThrow();

    expect(ProjectGroupsResponse.parse({ groups: [group] }).groups).toHaveLength(1);
    expect(DeleteProjectGroupResponse.parse({ groupId: "pg1", deleted: true })).toEqual({
      groupId: "pg1",
      deleted: true,
    });
    expect(() => DeleteProjectGroupResponse.parse({ groupId: "pg1", deleted: false })).toThrow();
  });

  it("round-trips the group status view with per-project needs-you", () => {
    const status: ProjectGroupStatus = {
      group,
      projects: [
        {
          projectId: "p1",
          projectName: "Storefront",
          archivedAt: null,
          needsYouCount: 2,
          status: {
            project: { id: "p1", name: "Storefront", kind: "github", mode: "assisted" },
            running: [],
            queued: [],
            scheduled: [],
            inbox: {
              open: 2,
              items: [{ id: "i1", kind: "question", title: "Which logo?", sessionId: "s1" }],
            },
            recent: [],
            factory: null,
          },
        },
        {
          projectId: "p2",
          projectName: "Billing",
          archivedAt: "2026-12-01T10:00:00.000Z",
          needsYouCount: 0,
          status: null,
        },
      ],
      needsYouCount: 2,
      workingCount: 3,
      crossProjectBatches: [],
    };
    expect(ProjectGroupStatus.parse(status)).toEqual(status);
    expect(ProjectGroupStatus.parse(JSON.parse(JSON.stringify(status)))).toEqual(status);
    expect(() => ProjectGroupStatus.parse({ ...status, needsYouCount: -1 })).toThrow();
  });

  it("round-trips a cross-project preview, request and result over send-once shapes", () => {
    expect(PreviewCrossProjectChangeRequest.parse({ brief: "  Bump the shared lib  " })).toEqual({
      brief: "Bump the shared lib",
    });
    expect(() => PreviewCrossProjectChangeRequest.parse({ brief: " " })).toThrow();

    const preview = SendOncePreview.parse({
      id: "so1",
      originalText: "Bump the shared lib",
      groupId: "pg1",
      createdAt: ts,
      parts: [part],
    });
    // A plain Send once preview has no group and still parses.
    const plain = SendOncePreview.parse({
      id: "so2",
      originalText: "Fix it",
      createdAt: ts,
      parts: [{ ...part, projectId: "p9" }],
    });
    expect(plain.groupId).toBeUndefined();

    const planned = CrossProjectChangePreview.parse({
      groupId: "pg1",
      groupName: group.name,
      preview,
    });
    expect(planned.preview.parts[0]?.projectId).toBe("p1");
    expect(planned.preview.groupId).toBe("pg1");

    const req = CrossProjectChangeRequest.parse({
      previewId: "so1",
      parts: [part],
    });
    expect(req.parts).toHaveLength(1);
    expect(() => CrossProjectChangeRequest.parse({ previewId: "so1", parts: [] })).toThrow();

    const item = {
      partId: "part1",
      projectId: "p1",
      projectName: "Storefront",
      text: "Bump the shared lib",
      title: "Bump the shared lib",
      sessionId: "s1",
      link: "/sessions/s1",
      status: "running" as const,
      done: false,
      error: null,
    };
    const result = CrossProjectChangeResult.parse({
      groupId: "pg1",
      previewId: "so1",
      batchId: "b1",
      items: [item],
      unassigned: [{ partId: "part2", text: "x", reason: "The project is gone or archived" }],
    });
    expect(result.batchId).toBe("b1");
    // The tracked batch carries the group; a batch from before groups has none.
    expect(
      SendOnceBatch.parse({
        ...result,
        id: "b1",
        originalText: "Bump",
        createdAt: ts,
        groupId: "pg1",
      }),
    ).toMatchObject({
      groupId: "pg1",
    });
    expect(
      SendOnceBatch.parse({
        id: "b0",
        originalText: "Old",
        createdAt: ts,
        items: [],
        unassigned: [],
      }).groupId,
    ).toBeUndefined();
  });

  it("round-trips the group events", () => {
    for (const type of ["project_group.created", "project_group.updated"] as const) {
      const event = { seq: 1, sessionId: null, ts, type, payload: { group } };
      expect(EventEnvelope.parse(event)).toEqual(event);
    }
    const deleted = {
      seq: 2,
      sessionId: null,
      ts,
      type: "project_group.deleted",
      payload: { groupId: "pg1" },
    };
    expect(EventEnvelope.parse(deleted)).toEqual(deleted);
    expect(() => EventEnvelope.parse({ ...deleted, payload: { groupId: 42 } })).toThrow();
  });
});
