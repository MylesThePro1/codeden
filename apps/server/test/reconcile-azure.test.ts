import type { Project, ProjectDetection } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { reconcileProject } from "../src/services/projects/reconcile";

const now = "2026-01-01T00:00:00.000Z";

function localProject(overrides: Partial<Extract<Project, { kind: "local" }>> = {}): Project {
  return {
    id: "p1",
    name: "Widgets",
    slug: "widgets",
    path: "/repo/widgets",
    isGitRepo: true,
    defaultBranch: "main",
    defaultProvider: null,
    defaultModel: null,
    defaultEffort: null,
    autonomy: null,
    autonomyMode: "assisted",
    visionPath: "VISION.md",
    factoryLimits: { maxConcurrentSessions: 3, maxReviewRounds: 5 },
    killSwitch: false,
    timezone: null,
    agentCiEnv: true,
    blockTrainingModels: true,
    groupSharing: { skills: true, memory: true },
    execution: { backend: "local" },
    pinned: false,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    kind: "local",
    ...overrides,
  } as Project;
}

function detection(overrides: Partial<ProjectDetection> = {}): ProjectDetection {
  return {
    isGitRepo: true,
    gitRoot: "/repo/widgets",
    remoteUrl: null,
    github: null,
    forge: null,
    bitbucket: null,
    gitlab: null,
    defaultBranch: "main",
    currentBranch: "main",
    packageManager: null,
    suggestedSetupCommands: [],
    ...overrides,
  };
}

const azureRemote = {
  kind: "azure_devops" as const,
  organization: "acme",
  project: "Widgets",
  repo: "widgets",
  baseUrl: "https://dev.azure.com/acme",
  remoteUrl: "https://dev.azure.com/acme/Widgets/_git/widgets",
};

describe("reconcileProject (Azure DevOps read-only surfacing)", () => {
  it("surfaces an Azure remote on a local project without changing its kind", () => {
    const result = reconcileProject(
      localProject(),
      detection({
        remoteUrl: azureRemote.remoteUrl,
        forge: azureRemote,
      }),
      { now, gitDirPresent: true, ownCheckout: true, hasLocalWork: false },
    );

    expect(result.changed).toBe(true);
    expect(result.outcome).toBe("azure_connected");
    expect(result.project.kind).toBe("local");
    if (result.project.kind !== "local") throw new Error("expected local");
    expect(result.project.azureDevOps).toEqual(azureRemote);
    expect(result.message).toContain("Azure DevOps");
    expect(result.message).toContain("acme/Widgets/widgets");
  });

  it("is stable when the same Azure remote is detected again", () => {
    const project = localProject({ azureDevOps: azureRemote });
    const result = reconcileProject(
      project,
      detection({
        remoteUrl: azureRemote.remoteUrl,
        forge: azureRemote,
      }),
      { now, gitDirPresent: true, ownCheckout: true, hasLocalWork: false },
    );

    expect(result.changed).toBe(false);
    expect(result.outcome).toBe("unchanged");
    expect(result.project).toBe(project);
  });

  it("clears a stale Azure remote when origin is no longer Azure", () => {
    const project = localProject({ azureDevOps: azureRemote });
    const result = reconcileProject(
      project,
      detection({
        remoteUrl: "https://example.com/other.git",
        forge: null,
      }),
      { now, gitDirPresent: true, ownCheckout: true, hasLocalWork: false },
    );

    expect(result.changed).toBe(true);
    if (result.project.kind !== "local") throw new Error("expected local");
    expect(result.project.azureDevOps).toBeUndefined();
  });
});
