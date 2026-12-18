import { describe, expect, it } from "vitest";
import {
  BITBUCKET_CAPABILITIES,
  BitbucketCapabilities,
  Project,
  ProjectDetection,
  SecretKey,
} from "../src";

const ts = "2026-12-16T10:00:00.000Z";

const bitbucket = {
  workspace: "acme",
  repo: "widgets",
  remoteUrl: "git@bitbucket.org:acme/widgets.git",
  defaultBranch: "main",
};

describe("bitbucket contracts", () => {
  it("round-trips a bitbucket project", () => {
    const project = Project.parse({
      id: "p1",
      kind: "bitbucket",
      name: "Widgets",
      slug: "widgets",
      path: "C:/Projects/widgets",
      defaultBranch: "main",
      defaultProvider: null,
      autonomy: null,
      timezone: null,
      createdAt: ts,
      updatedAt: ts,
      archivedAt: null,
      bitbucket,
    });
    expect(project.kind).toBe("bitbucket");
    if (project.kind === "bitbucket") expect(project.bitbucket).toEqual(bitbucket);
    expect(Project.parse(project)).toEqual(project);
  });

  it("rejects a bitbucket project without its coordinates", () => {
    const parsed = Project.safeParse({
      id: "p1",
      kind: "bitbucket",
      name: "Widgets",
      slug: "widgets",
      path: "C:/Projects/widgets",
      defaultBranch: "main",
      defaultProvider: null,
      autonomy: null,
      timezone: null,
      createdAt: ts,
      updatedAt: ts,
      archivedAt: null,
    });
    expect(parsed.success).toBe(false);
  });

  it("carries bitbucket detection and defaults it to null", () => {
    const base = {
      isGitRepo: true,
      gitRoot: "C:/Projects/widgets",
      remoteUrl: "git@bitbucket.org:acme/widgets.git",
      github: null,
      defaultBranch: "main",
      currentBranch: "main",
      packageManager: null,
      suggestedSetupCommands: [],
    };
    expect(ProjectDetection.parse({ ...base, bitbucket }).bitbucket).toEqual(bitbucket);
    expect(ProjectDetection.parse(base).bitbucket).toBeNull();
  });

  it("offers the bitbucket token secret", () => {
    expect(SecretKey.options).toContain("bitbucket.token");
  });

  it("names the read-only capabilities", () => {
    expect(BitbucketCapabilities.parse(BITBUCKET_CAPABILITIES)).toEqual(BITBUCKET_CAPABILITIES);
    expect(BITBUCKET_CAPABILITIES.commitStatuses).toBe(true);
    expect(BITBUCKET_CAPABILITIES.pipelineSteps).toBe(false);
    expect(BITBUCKET_CAPABILITIES.writes).toBe(false);
  });
});
