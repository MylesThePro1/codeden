import {
  EventEnvelope,
  type FactoryItem,
  type PathClaim,
  type PathClaimReason,
} from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { prDecidedOutside } from "../src/services/factory/merge";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

let env: FactoryEnv;
afterEach(() => env?.close());

function backlogItem(
  explicitPaths: string[] = ["test/counter.test.ts", "package.json"],
): FactoryItem {
  return env.factory.data.createItem({
    projectId: env.project.id,
    workKey: "issue:42",
    title: "Add a counter",
    summary: "Implement src/counter.ts",
    source: "issue",
    stage: "backlog",
    type: "feature",
    acceptanceCriteria: ["Update package.json"],
    explicitPaths,
  });
}

async function start(item: FactoryItem): Promise<FactoryItem> {
  env.factory.start();
  await env.factory.setMode(env.project.id, {
    mode: "software_factory",
    limits: { ...env.project.factoryLimits, autoMerge: true },
  });
  await env.factory.tick(env.project.id);
  return env.factory.data.item(item.id) as FactoryItem;
}

function claims(): PathClaim[] {
  return env.factory.data.pathClaims.list();
}

function releaseLogged(sessionId: string, reason: PathClaimReason, itemId?: string): boolean {
  return env.store.listAfter(0, 10_000).some((raw) => {
    const event = EventEnvelope.safeParse(raw);
    if (!event.success || event.data.type !== "factory.path_claim.updated") return false;
    return (
      event.data.payload.action === "released" &&
      event.data.payload.claim.sessionId === sessionId &&
      (!itemId || event.data.payload.claim.itemId === itemId) &&
      event.data.payload.reason === reason
    );
  });
}

describe("factory path claims", () => {
  it("records inferred and explicit paths, and rebuilds only from live work", async () => {
    env = createFactoryEnv();
    const queued = backlogItem();
    const building = await start(queued);
    expect(building.stage).toBe("building");
    expect(claims()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemId: queued.id,
          sessionId: building.builderSessionId,
          path: "src/counter.ts",
          source: "inferred",
        }),
        expect.objectContaining({
          itemId: queued.id,
          sessionId: building.builderSessionId,
          path: "package.json",
          source: "explicit",
        }),
        expect.objectContaining({
          itemId: queued.id,
          sessionId: building.builderSessionId,
          path: "test/counter.test.ts",
          source: "explicit",
        }),
      ]),
    );

    const stale: PathClaim = {
      projectId: env.project.id,
      itemId: "stale-item",
      sessionId: "stale-session",
      path: "old/claim.ts",
      source: "explicit",
      claimedAt: new Date().toISOString(),
    };
    env.store.append([
      {
        type: "factory.path_claim.updated",
        sessionId: null,
        payload: { action: "claimed", claim: stale, reason: "work_started" },
      },
    ]);
    env.restart();
    expect(claims().map(({ itemId, path }) => ({ itemId, path }))).toEqual(
      expect.arrayContaining([
        { itemId: queued.id, path: "src/counter.ts" },
        { itemId: queued.id, path: "package.json" },
        { itemId: queued.id, path: "test/counter.test.ts" },
      ]),
    );
    expect(claims().some((claim) => claim.itemId === "stale-item")).toBe(false);
  });

  it("releases claims when factory work is stopped", async () => {
    env = createFactoryEnv();
    const building = await start(backlogItem());
    const sessionId = building.builderSessionId as string;
    expect(claims()).not.toHaveLength(0);

    await env.factory.setKillSwitch(env.project.id, true);

    expect(claims()).toHaveLength(0);
    expect(releaseLogged(sessionId, "session_stopped")).toBe(true);
  });

  it("releases claims when a claimed session is archived", async () => {
    env = createFactoryEnv();
    const building = await start(backlogItem());
    const sessionId = building.builderSessionId as string;
    await env.setStatus(sessionId, "interrupted");
    expect(claims()).not.toHaveLength(0);

    env.factory.archiver.push([sessionId]);
    await env.factory.archiver.idle();

    expect(claims()).toHaveLength(0);
    expect(releaseLogged(sessionId, "session_archived")).toBe(true);
  });

  it("carries selected scout finding paths into the filed issue", async () => {
    env = createFactoryEnv();
    await env.factory.setMode(env.project.id, {
      mode: "dark_factory",
      limits: { ...env.project.factoryLimits, autoMerge: true },
      tuning: { minBacklog: 2 },
    });
    await env.factory.tick(env.project.id);
    const loop = env.factory.data.loop(env.project.id);
    if (!loop?.scout.sessionId || !loop.scout.round) {
      throw new Error("Expected a scout round after the factory tick");
    }
    const session = env.repo.get(loop.scout.sessionId);
    const round = loop.scout.round;
    env.factory.data.saveLoop({
      ...loop,
      scout: {
        ...loop.scout,
        round: {
          ...round,
          phase: "filing",
          findings: [
            ...round.findings,
            {
              id: "features-claim-path",
              area: "features",
              title: "Update the counter view",
              summary: "The counter view needs an explicit path.",
              type: "feature",
              severity: "medium",
              acceptanceCriteria: ["The counter view updates"],
              paths: ["src/counter-view.ts"],
            },
          ],
        },
      },
    });

    const filed = await env.factory.fileIssue(session, {
      title: "Update the counter view",
      summary: "The counter view needs an explicit path.",
      type: "feature",
      priority: "normal",
      acceptanceCriteria: ["The counter view updates"],
      findingIds: ["features-claim-path"],
    });

    expect(env.factory.data.item(filed.itemId)?.explicitPaths).toEqual(["src/counter-view.ts"]);
  });

  it("releases claims when their project is archived", async () => {
    env = createFactoryEnv();
    const building = await start(backlogItem());
    const sessionId = building.builderSessionId as string;
    await env.setStatus(sessionId, "idle");

    env.factory.ctx.projects.archive(env.project.id);

    expect(claims()).toHaveLength(0);
    expect(releaseLogged(sessionId, "project_archived")).toBe(true);
  });

  it("releases claims when the item's pull request is merged", async () => {
    env = createFactoryEnv();
    const building = await start(backlogItem());
    const pr = env.gh.openPr({
      sessionId: building.builderSessionId,
      title: building.title,
      files: ["src/counter.ts"],
    });
    const verifying = env.factory.data.updateItem(building.id, (item) => ({
      ...item,
      stage: "verifying",
      pr: pr.ref,
    }));
    expect(claims()).not.toHaveLength(0);

    expect(prDecidedOutside(env.factory.ctx, verifying, { ...pr.ref, state: "merged" })).toBe(true);

    expect(claims()).toHaveLength(0);
    expect(releaseLogged(building.builderSessionId as string, "pr_merged", building.id)).toBe(true);
  });
});
