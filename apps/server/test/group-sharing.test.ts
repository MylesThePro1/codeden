import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectGroup } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import type { Exec } from "../src/services/exec";
import { removeTree } from "./support/remove-tree";

const TOKEN = "a".repeat(64);

/** No provider tools on this machine: projects are created from their folders, no runner runs. */
const fakeExec: Exec = async (command) => ({
  code: null,
  stdout: "",
  stderr: "",
  notFound: true,
  timedOut: false,
  path: command,
});

describe("project group sharing (#199, upstream #596)", () => {
  let home: string;
  let dataDir: string;
  let server: RunningServer;
  let a: string;
  let b: string;
  let c: string;
  let group: ProjectGroup;

  const groups = () => server.services.orchestration.groups;

  const addProject = async (name: string): Promise<string> => {
    const path = join(home, name);
    mkdirSync(path, { recursive: true });
    const created = await server.services.projects.create({ source: { type: "local", path } });
    return created.project.id;
  };

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "codeden-group-sharing-"));
    dataDir = join(home, "data");
    server = await startServer({
      port: 0,
      dataDir,
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      exec: fakeExec,
      userHome: join(home, "user"),
    });
    a = await addProject("alpha");
    b = await addProject("beta");
    c = await addProject("gamma");
    group = groups().create({ name: "Family", projectIds: [a, b] });
  });

  afterEach(async () => {
    await server?.close();
    await removeTree(home);
  });

  it("shares nothing until the group opts in", () => {
    expect(group.sharing).toEqual({ skills: false, memory: false });
    expect(groups().sharedSkillsFor(a, { modelMayTrain: false })).toEqual([]);
    expect(() => groups().readMemoryFor(a, "s-a", { modelMayTrain: false })).toThrow(
      /no group that shares memory/,
    );
  });

  it("names a sharing group in the prompt only for member projects that take part", () => {
    groups().update(group.id, { sharing: { memory: true } });
    expect(groups().promptMemoryGroup(a)?.id).toBe(group.id);
    expect(groups().sharesMemory(a)).toBe(true);
    // Not a member: no group, no tools.
    expect(groups().promptMemoryGroup(c)).toBeNull();
    expect(groups().sharesMemory(c)).toBe(false);
    // A member that opted out gets nothing either.
    server.services.projects.update(a, { groupSharing: { memory: false } });
    expect(groups().promptMemoryGroup(a)).toBeNull();
    expect(groups().sharesMemory(a)).toBe(false);
    expect(() =>
      groups().stageMemory({
        projectId: a,
        sessionId: "s-a",
        role: "agent",
        kind: "fact",
        text: "Nope",
      }),
    ).toThrow(/opted out/);
  });

  it("gives skills only to member projects that take part", () => {
    const skill = { name: "release-notes", description: "Write notes", body: "# Steps" };
    groups().update(group.id, { sharing: { skills: true }, skills: [skill] });
    expect(
      groups()
        .sharedSkillsFor(a, { modelMayTrain: false })
        .map((f) => f.name),
    ).toEqual(["release-notes"]);
    expect(groups().sharedSkillsFor(b, { modelMayTrain: false })).toHaveLength(1);
    // Not a member: nothing, even though the group shares.
    expect(groups().sharedSkillsFor(c, { modelMayTrain: false })).toEqual([]);
    // A project opts out without leaving the group.
    server.services.projects.update(a, { groupSharing: { skills: false } });
    expect(groups().sharedSkillsFor(a, { modelMayTrain: false })).toEqual([]);
    expect(groups().sharedSkillsFor(b, { modelMayTrain: false })).toHaveLength(1);
    // The data policy is a hard gate: both projects block may-train models by default.
    expect(groups().sharedSkillsFor(b, { modelMayTrain: true })).toEqual([]);
    server.services.projects.update(b, { blockTrainingModels: false });
    expect(groups().sharedSkillsFor(b, { modelMayTrain: true })).toHaveLength(1);
  });

  it("stages memory entries and shares only reviewed ones", () => {
    groups().update(group.id, { sharing: { memory: true } });
    const fromA = groups().stageMemory({
      projectId: a,
      sessionId: "s-a",
      role: "agent",
      kind: "fact",
      text: "The header lives in the ui package",
    });
    const fromB = groups().stageMemory({
      projectId: b,
      sessionId: "s-b",
      role: "pm",
      kind: "decision",
      text: "Use pnpm everywhere",
    });
    expect(fromA.state).toBe("staged");
    // A session sees its own staged entry, never another project's.
    expect(
      groups()
        .readMemoryFor(a, "s-a", { modelMayTrain: false })
        .entries.map((e) => e.id),
    ).toEqual([fromA.id]);
    expect(groups().readMemoryFor(a, "s-x", { modelMayTrain: false }).entries).toEqual([]);
    // Review shares them; a decided entry is not decided again.
    groups().decideMemoryEntry(group.id, fromA.id, "share");
    groups().decideMemoryEntry(group.id, fromB.id, "share");
    expect(() => groups().decideMemoryEntry(group.id, fromA.id, "share")).toThrow(/already shared/);
    expect(groups().readMemoryFor(a, "s-a", { modelMayTrain: false }).entries).toHaveLength(2);
    // Staged entries are editable; shared ones are not.
    const staged = groups().stageMemory({
      projectId: a,
      sessionId: "s-a",
      role: "agent",
      kind: "fact",
      text: "Draft",
    });
    expect(groups().updateMemoryEntry(group.id, staged.id, "  Edited  ").text).toBe("Edited");
    expect(() => groups().updateMemoryEntry(group.id, fromA.id, "Nope")).toThrow(/staged/);
    groups().decideMemoryEntry(group.id, staged.id, "reject");
    expect(
      groups()
        .readMemoryFor(a, "s-a", { modelMayTrain: false })
        .entries.map((e) => e.id),
    ).toEqual([fromA.id, fromB.id]);
  });

  it("consults each source project's policy at read time, never a snapshot", () => {
    groups().update(group.id, { sharing: { memory: true } });
    const fromA = groups().stageMemory({
      projectId: a,
      sessionId: "s-a",
      role: "agent",
      kind: "fact",
      text: "From alpha",
    });
    const fromB = groups().stageMemory({
      projectId: b,
      sessionId: "s-b",
      role: "agent",
      kind: "fact",
      text: "From beta",
    });
    groups().decideMemoryEntry(group.id, fromA.id, "share");
    groups().decideMemoryEntry(group.id, fromB.id, "share");

    // Both projects block may-train models: a may-train reader gets neither entry, only a count.
    const blocked = groups().readMemoryFor(a, "s-a", { modelMayTrain: true });
    expect(blocked.entries).toEqual([]);
    expect(blocked.withheld).toBe(2);
    expect(blocked.policyBlocked).toBe(true);
    // Beta opts in (#81) but alpha still blocks: the shared store is withheld as a whole,
    // because beta's own entry could carry what a no-train session read from alpha.
    server.services.projects.update(b, { blockTrainingModels: false });
    const stillBlocked = groups().readMemoryFor(a, "s-a", { modelMayTrain: true });
    expect(stillBlocked.entries).toEqual([]);
    expect(stillBlocked.withheld).toBe(2);
    expect(stillBlocked.policyBlocked).toBe(true);
    // The policy is read fresh: alpha opting in changes the same entries' answer at once.
    server.services.projects.update(a, { blockTrainingModels: false });
    const allowed = groups().readMemoryFor(a, "s-a", { modelMayTrain: true });
    expect(allowed.entries).toHaveLength(2);
    expect(allowed.policyBlocked).toBe(false);
    // A no-train reader is unaffected by the block.
    server.services.projects.update(b, { blockTrainingModels: true });
    const noTrain = groups().readMemoryFor(a, "s-a", { modelMayTrain: false });
    expect(noTrain.entries).toHaveLength(2);
    expect(noTrain.policyBlocked).toBe(false);
  });

  it("honours a project's opt-out, ambiguity and group deletion", () => {
    groups().update(group.id, { sharing: { memory: true } });
    const fromB = groups().stageMemory({
      projectId: b,
      sessionId: "s-b",
      role: "agent",
      kind: "fact",
      text: "From beta",
    });
    groups().decideMemoryEntry(group.id, fromB.id, "share");
    // Opting out hides the project's entries from others too, and closes its own tools.
    server.services.projects.update(b, { groupSharing: { memory: false } });
    const afterOptOut = groups().readMemoryFor(a, "s-a", { modelMayTrain: false });
    expect(afterOptOut.entries).toEqual([]);
    expect(afterOptOut.withheld).toBe(1);
    expect(() => groups().readMemoryFor(b, "s-b", { modelMayTrain: false })).toThrow(/opted out/);
    server.services.projects.update(b, { groupSharing: { memory: true } });
    // In two sharing groups: the call must name one; a named one works.
    const other = groups().create({ name: "Other", projectIds: [b], sharing: { memory: true } });
    expect(() => groups().readMemoryFor(b, "s-b", { modelMayTrain: false })).toThrow(
      /several groups/,
    );
    expect(
      groups().readMemoryFor(b, "s-b", { modelMayTrain: false, groupId: other.id }).entries,
    ).toEqual([]);
    // Deleting a group takes its memory with it; its projects stay.
    groups().deleteGroup(group.id);
    expect(() => groups().listMemory(group.id)).toThrow(/Group not found/);
    expect(server.services.projects.get(b).id).toBe(b);
  });
});
