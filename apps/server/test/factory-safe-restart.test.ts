import { afterEach, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;

afterEach(() => {
  env?.close();
});

const { item, enable, tick, backlogItem } = factorySteps(() => env);

it("finish-and-pause drains in-flight work, keeps the queue, and marks resume after restart", async () => {
  env = createFactoryEnv({ limits: { maxConcurrentSessions: 1 } });
  await enable();
  const building = backlogItem("A", 3);
  const queued = backlogItem("B", 4);
  await tick();
  expect(item(building.id).stage).toBe("building");
  expect(item(queued.id).stage).toBe("backlog");

  const res = await env.factory.finishAndPause();
  expect(res.projects).toHaveLength(1);
  expect(res.projects[0]).toMatchObject({
    projectId: env.project.id,
    draining: true,
    inFlight: 1,
    queued: 1,
    note: null,
  });
  expect(res.inFlight).toBe(1);
  expect(res.queued).toBe(1);

  const status = await env.factory.status(env.project.id);
  expect(status.loopState).toBe("draining");
  expect(status.resumeAfterRestart).toBe(true);
  expect(status.drain).toMatchObject({ inFlight: 1, resumeAfterRestart: true });
});

it("finish-and-pause stops at once with nothing in flight but keeps the queue and the restart mark", async () => {
  env = createFactoryEnv();
  await enable();
  const queued = backlogItem("Queued", 5);
  expect(item(queued.id).stage).toBe("backlog");

  const res = await env.factory.finishAndPause();
  expect(res.projects[0]).toMatchObject({
    draining: false,
    inFlight: 0,
    queued: 1,
    note: null,
  });

  const status = await env.factory.status(env.project.id);
  expect(status.killSwitch).toBe(true);
  expect(status.loopState).toBe("stopped");
  expect(status.resumeAfterRestart).toBe(true);
  expect(status.drain).toBeNull();
  // The queue is saved.
  expect(item(queued.id).stage).toBe("backlog");
});

it("resumes a finish-and-paused loop on the next start and keeps the queue", async () => {
  env = createFactoryEnv();
  await enable();
  const queued = backlogItem("Queued", 6);
  await env.factory.finishAndPause();

  await env.factory.resumeAfterRestarts();

  const status = await env.factory.status(env.project.id);
  expect(status.killSwitch).toBe(false);
  expect(status.loopState).not.toBe("stopped");
  expect(status.loopState).not.toBe("draining");
  expect(status.resumeAfterRestart).toBe(false);
  expect(status.drain).toBeNull();
  expect(item(queued.id).stage).toBe("backlog");
});

it("keeps a paused loop paused when resuming after a restart cut the drain short", async () => {
  env = createFactoryEnv();
  await enable();
  const loop = env.factory.data.loopOrNew(env.project.id);
  env.factory.data.saveLoop({
    ...loop,
    state: "paused",
    pausedReason: "rate limited",
    drain: { startedAt: new Date().toISOString(), itemIds: [], deadline: null },
  });
  // The kill-switch fields are written through noteSwitch, as the switch itself does.
  env.factory.data.noteSwitch(env.project.id, { resumeAfterRestart: true });

  await env.factory.resumeAfterRestarts();

  const status = await env.factory.status(env.project.id);
  expect(status.killSwitch).toBe(false);
  expect(status.loopState).toBe("paused");
  expect(status.pausedReason).toBe("rate limited");
  expect(status.resumeAfterRestart).toBe(false);
  expect(status.drain).toBeNull();
});

it("manual resume and stop now clear the restart mark", async () => {
  env = createFactoryEnv();
  await enable();
  backlogItem("Queued", 7);
  await env.factory.finishAndPause();
  expect((await env.factory.status(env.project.id)).resumeAfterRestart).toBe(true);

  await env.factory.resume(env.project.id);
  expect((await env.factory.status(env.project.id)).resumeAfterRestart).toBe(false);

  // Mark again, then Stop now cancels it.
  env.factory.data.noteSwitch(env.project.id, { resumeAfterRestart: true });
  await env.factory.setKillSwitch(env.project.id, true);
  expect((await env.factory.status(env.project.id)).resumeAfterRestart).toBe(false);
});

it("finish-and-pause reports projects that cannot drain instead of failing the whole request", async () => {
  env = createFactoryEnv();
  await enable();
  // Global kill switch makes a per-project drain unavailable.
  await env.factory.setGlobalKillSwitch(true);

  const res = await env.factory.finishAndPause();
  expect(res.projects).toHaveLength(1);
  expect(res.projects[0]).toMatchObject({
    projectId: env.project.id,
    draining: false,
    inFlight: 0,
    note: expect.stringContaining("global kill switch"),
  });
});

it("rejects resumeAfterRestart without a drain", async () => {
  env = createFactoryEnv();
  await enable();
  await expect(
    env.factory.setKillSwitch(env.project.id, true, { mode: "now", resumeAfterRestart: true }),
  ).rejects.toThrow(/Finish and pause/);
});
