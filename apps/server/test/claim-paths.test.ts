import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { EventOf, PathClaim, Role } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sampleSession } from "./helpers";
import { SetupEnv } from "./support/setup-env";

let env: SetupEnv;
let projectId: string;
let otherProjectId: string;
const sessionId = "claim-agent";
const otherSessionId = "claim-other-agent";

beforeAll(async () => {
  env = await SetupEnv.start();
  const path = join(env.home, "claim-app");
  const otherPath = join(env.home, "claim-other-app");
  mkdirSync(path);
  mkdirSync(otherPath);
  projectId = (await env.services.projects.create({ source: { type: "local", path } })).project.id;
  otherProjectId = (
    await env.services.projects.create({ source: { type: "local", path: otherPath } })
  ).project.id;
  const meta = {
    workspaceMode: "repo_root" as const,
    workspaceFallback: null,
    forced: null,
    queuedBehind: [],
  };
  for (const [id, workKey] of [
    [sessionId, "request:claim-paths"],
    [otherSessionId, "request:claim-paths-other"],
  ] as const) {
    env.services.sessionRepo.create(
      {
        ...sampleSession,
        id,
        projectId,
        role: "agent",
        status: "idle",
        cwd: path,
        scope: { projectId },
        workKey,
      },
      meta,
    );
  }
});

afterAll(async () => {
  await env?.close();
});

const claims = () => env.services.factory.data.pathClaims.list(projectId);

const claimEvents = () =>
  env.services.store
    .listAfter(0, 10_000)
    .flatMap((raw) => {
      const event = raw as { type?: string; payload?: EventOf<"factory.path_claim.updated"> };
      return event.type === "factory.path_claim.updated" && event.payload ? [event.payload] : [];
    })
    .map((payload) => payload as EventOf<"factory.path_claim.updated">);

const call = (
  args: unknown,
  overrides: { role?: Role; projectId?: string | null; sessionId?: string } = {},
) =>
  env.services.tools.call("claim_paths", args, {
    role: overrides.role ?? "agent",
    sessionId: overrides.sessionId ?? sessionId,
    projectId: overrides.projectId === undefined ? projectId : (overrides.projectId ?? null),
    caller: "mcp",
    signal: new AbortController().signal,
  });

const agentClaimPaths = (sessionIdToCheck: string) =>
  claims()
    .filter((claim) => claim.sessionId === sessionIdToCheck && claim.source === "agent")
    .map((claim) => claim.path)
    .sort();

describe("claim_paths MCP tool", () => {
  it("is listed only for project agents and enforces role and project guards", async () => {
    expect(
      env.services.tools.list("agent", { projectId, sessionId }).map((tool) => tool.name),
    ).toContain("claim_paths");
    expect(
      env.services.tools.list("pm", { projectId, sessionId }).map((tool) => tool.name),
    ).not.toContain("claim_paths");
    expect(
      env.services.tools
        .list("orchestrator", { projectId: null, sessionId: "orc" })
        .map((tool) => tool.name),
    ).not.toContain("claim_paths");

    const pm = await call({ action: "claim", paths: ["src/a.ts"] }, { role: "pm" });
    expect(pm.isError).toBe(true);
    expect(pm.text).toContain("Unknown tool: claim_paths");
    const orchestrator = await call(
      { action: "claim", paths: ["src/a.ts"] },
      { role: "orchestrator", projectId: null },
    );
    expect(orchestrator.isError).toBe(true);
    expect(orchestrator.text).toContain("Unknown tool: claim_paths");
    const noProject = await call({ action: "claim", paths: ["src/a.ts"] }, { projectId: null });
    expect(noProject.isError).toBe(true);
    expect(noProject.text).toContain("needs a project");
    const notAgent = await call({ action: "claim", paths: ["src/a.ts"] }, { sessionId: "orc" });
    expect(notAgent.isError).toBe(true);
    expect(notAgent.text).toContain("agent session in this project");
    const wrongProject = await call(
      { action: "claim", paths: ["src/a.ts"] },
      { projectId: otherProjectId },
    );
    expect(wrongProject.isError).toBe(true);
    expect(wrongProject.text).toContain("agent session in this project");
    expect(claims()).toHaveLength(0);
  });

  it("claims normalized paths, releases only the caller's agent claims and keeps factory claims", async () => {
    const item = env.services.factory.data.createItem({
      projectId,
      workKey: "issue:585",
      title: "Claim paths",
      summary: "Use src/a.ts",
      source: "issue",
      stage: "backlog",
      type: "feature",
      acceptanceCriteria: ["Update src/a.ts"],
      explicitPaths: ["src/a.ts"],
    });
    env.services.factory.data.pathClaims.syncItem(
      { ...item, stage: "building", builderSessionId: sessionId },
      () => true,
    );
    expect(claims()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemId: item.id,
          sessionId,
          path: "src/a.ts",
          source: "explicit",
        }),
      ]),
    );

    const other = await call(
      { action: "claim", paths: ["src/a.ts", "src/other.ts"] },
      { sessionId: otherSessionId },
    );
    expect(other.isError, other.text).toBe(false);
    const claimed = await call({
      action: "claim",
      paths: [" src/a.ts ", "src/a.ts", "src/b.ts"],
    });
    expect(claimed.isError, claimed.text).toBe(false);
    const output = JSON.parse(claimed.text) as {
      action: string;
      paths: string[];
      claims: PathClaim[];
    };
    expect(output.action).toBe("claim");
    expect(output.paths).toEqual(["src/a.ts", "src/b.ts"]);
    expect(output.claims.map((claim) => claim.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(
      output.claims.every((claim) => claim.source === "agent" && claim.sessionId === sessionId),
    ).toBe(true);
    expect(agentClaimPaths(sessionId)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(agentClaimPaths(otherSessionId)).toEqual(["src/a.ts", "src/other.ts"]);
    expect(claimEvents()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "claimed",
          reason: "agent_updated",
          claim: expect.objectContaining({
            projectId,
            sessionId,
            path: "src/b.ts",
            source: "agent",
          }),
        }),
      ]),
    );

    // Releasing by one session leaves the other session's and the factory claims alone.
    const releaseB = await call({ action: "release", paths: ["src/b.ts"] });
    expect(releaseB.isError, releaseB.text).toBe(false);
    expect(agentClaimPaths(sessionId)).toEqual(["src/a.ts"]);
    expect(agentClaimPaths(otherSessionId)).toEqual(["src/a.ts", "src/other.ts"]);
    expect(claims().some((claim) => claim.itemId === item.id && claim.path === "src/a.ts")).toBe(
      true,
    );

    const releaseA = await call(
      { action: "release", paths: ["src/a.ts"] },
      { sessionId: otherSessionId },
    );
    expect(releaseA.isError, releaseA.text).toBe(false);
    expect(agentClaimPaths(sessionId)).toEqual(["src/a.ts"]);
    expect(agentClaimPaths(otherSessionId)).toEqual(["src/other.ts"]);
    expect(claims().some((claim) => claim.itemId === item.id && claim.path === "src/a.ts")).toBe(
      true,
    );
    expect(claimEvents()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "released",
          reason: "agent_updated",
          claim: expect.objectContaining({
            sessionId: otherSessionId,
            path: "src/a.ts",
            source: "agent",
          }),
        }),
      ]),
    );

    // The other session's claims end with it.
    env.services.sessionRepo.workspaceUpdate([otherSessionId], (session) => ({
      ...session,
      status: "stopped",
    }));
    expect(claims().some((claim) => claim.sessionId === otherSessionId)).toBe(false);
    expect(claims().some((claim) => claim.itemId === item.id)).toBe(true);
  });

  it("rejects invalid and traversal paths without changing the live claims", async () => {
    const before = agentClaimPaths(sessionId);
    for (const paths of [
      ["../outside.ts"],
      ["/etc/passwd"],
      ["src\\win.ts"],
      ["src/./a.ts"],
      ["src//a.ts"],
      [],
    ]) {
      const result = await call({ action: "claim", paths });
      expect(result.isError, JSON.stringify(paths)).toBe(true);
      expect(result.text).toContain("Invalid input for claim_paths");
    }
    const release = await call({ action: "release", paths: ["../outside.ts"] });
    expect(release.isError).toBe(true);
    expect(agentClaimPaths(sessionId)).toEqual(before);
  });
});
