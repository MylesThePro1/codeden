import { describe, expect, it } from "vitest";
import {
  DeleteProjectFolderRequest,
  DisconnectGithubResponse,
  EventEnvelope,
  FsCreateDirectoryRequest,
  FsCreateDirectoryResponse,
  Project,
  ProjectDevServerResponse,
  ProjectRefreshOutcome,
  RefreshProjectResponse,
  UpdateProjectDevServerRequest,
} from "../src";
import { sampleProject, ts } from "./fixtures";

function roundTrip<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
  const first = schema.parse(value);
  const second = schema.parse(JSON.parse(JSON.stringify(first)));
  expect(second).toEqual(first);
  return second;
}

const local = { ...sampleProject, kind: "local" as const, github: undefined };
const detected = {
  isGitRepo: true,
  gitRoot: "C:/Projects/codeden",
  remoteUrl: "https://github.com/acme/codeden.git",
  github: {
    owner: "acme",
    repo: "codeden",
    remoteUrl: "https://github.com/acme/codeden.git",
    defaultBranch: "main",
  },
  gitlab: null,
  defaultBranch: "main",
  currentBranch: "main",
  packageManager: "pnpm",
  suggestedSetupCommands: ["pnpm install"],
};

describe("project re-detection", () => {
  it("round-trips a project with a remote warning, and one without", () => {
    const warned = roundTrip(Project, {
      ...sampleProject,
      remoteWarning: { code: "github_remote_missing", remoteUrl: null, detectedAt: ts },
    });
    expect(warned.remoteWarning).toEqual({
      code: "github_remote_missing",
      remoteUrl: null,
      detectedAt: ts,
    });
    expect(roundTrip(Project, sampleProject).remoteWarning).toBeUndefined();
    expect(
      Project.safeParse({ ...sampleProject, remoteWarning: { code: "other", detectedAt: ts } })
        .success,
    ).toBe(false);
  });

  it("parses project events written before remote warnings existed", () => {
    const envelope = roundTrip(EventEnvelope, {
      type: "project.updated",
      sessionId: null,
      payload: { project: sampleProject },
      seq: 1,
      ts,
    });
    expect(envelope.type === "project.updated" && envelope.payload.project.remoteWarning).toBe(
      undefined,
    );
  });

  it("round-trips every refresh outcome", () => {
    for (const outcome of ProjectRefreshOutcome.options) {
      roundTrip(RefreshProjectResponse, {
        project: outcome === "github_connected" ? sampleProject : local,
        outcome,
        changed: outcome !== "unchanged" && outcome !== "folder_missing",
        message: "Connected to acme/codeden",
        detected: outcome === "folder_missing" ? null : detected,
      });
    }
    expect(
      RefreshProjectResponse.safeParse({
        project: local,
        outcome: "upgraded",
        changed: true,
        message: "",
        detected: null,
      }).success,
    ).toBe(false);
  });

  it("round-trips the disconnect response", () => {
    expect(roundTrip(DisconnectGithubResponse, { project: local }).project.kind).toBe("local");
  });

  it("round-trips the delete-folder request and its audit event", () => {
    expect(roundTrip(DeleteProjectFolderRequest, { confirmation: "app" })).toEqual({
      confirmation: "app",
    });
    const event = roundTrip(EventEnvelope, {
      type: "project.folder_deleted",
      sessionId: null,
      payload: { projectId: "p1", path: "C:/Projects/app", outcome: "partial", remaining: 2 },
      seq: 3,
      ts,
    });
    expect(event.type === "project.folder_deleted" && event.payload.outcome).toBe("partial");
  });
});

describe("dev server settings contracts", () => {
  const settings = {
    devServer: { command: "pnpm dev", port: 5173, cwd: "web" },
    setup: ["pnpm install"],
    suggestion: { command: "pnpm run dev", setup: ["pnpm install --frozen-lockfile"] },
    problems: [],
    valid: true,
    sha256: "a".repeat(64),
  };

  it("round-trips the settings, with and without a dev server", () => {
    expect(roundTrip(ProjectDevServerResponse, settings)).toEqual(settings);
    const empty = roundTrip(ProjectDevServerResponse, {
      ...settings,
      devServer: null,
      setup: [],
      suggestion: { command: null, setup: [] },
      problems: ["checks: expected array, received string"],
      valid: false,
      sha256: null,
    });
    expect(empty.devServer).toBeNull();
    expect(empty.sha256).toBeNull();
  });

  it("round-trips a save and rejects an empty command", () => {
    const request = { devServer: { command: "npm run dev" }, setup: [], expectedSha256: null };
    expect(roundTrip(UpdateProjectDevServerRequest, request)).toEqual(request);
    expect(
      UpdateProjectDevServerRequest.safeParse({ ...request, devServer: { command: "" } }).success,
    ).toBe(false);
  });
});

describe("folder creation contracts", () => {
  it("round-trips an existing parent and a single folder name", () => {
    const input = { parent: "/projects", name: "My App" };
    expect(FsCreateDirectoryRequest.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    expect(FsCreateDirectoryResponse.parse({ path: "/projects/My App" })).toEqual({
      path: "/projects/My App",
    });
  });

  it("rejects unsafe and non-portable folder names", () => {
    for (const name of ["", ".", "..", "../escape", "a/b", "a\\b", ".git", "CON", "foo.", "foo "]) {
      expect(FsCreateDirectoryRequest.safeParse({ parent: "/projects", name }).success).toBe(false);
    }
  });
});

describe("folder creation contracts", () => {
  it("round-trips an existing parent and a single folder name", () => {
    const input = { parent: "/projects", name: "My App" };
    expect(FsCreateDirectoryRequest.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    expect(FsCreateDirectoryResponse.parse({ path: "/projects/My App" })).toEqual({
      path: "/projects/My App",
    });
  });

  it("rejects unsafe and non-portable folder names", () => {
    for (const name of ["", ".", "..", "../escape", "a/b", "a\\b", ".git", "CON", "foo.", "foo "]) {
      expect(FsCreateDirectoryRequest.safeParse({ parent: "/projects", name }).success).toBe(false);
    }
  });
});

describe("folder creation contracts", () => {
  it("round-trips an existing parent and a single folder name", () => {
    const input = { parent: "/projects", name: "My App" };
    expect(FsCreateDirectoryRequest.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    expect(FsCreateDirectoryResponse.parse({ path: "/projects/My App" })).toEqual({
      path: "/projects/My App",
    });
  });

  it("rejects unsafe and non-portable folder names", () => {
    for (const name of ["", ".", "..", "../escape", "a/b", "a\\b", ".git", "CON", "foo.", "foo "]) {
      expect(FsCreateDirectoryRequest.safeParse({ parent: "/projects", name }).success).toBe(false);
    }
  });
});
