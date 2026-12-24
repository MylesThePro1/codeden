import type { Session } from "@codeden/contracts";
import { afterEach, expect, it } from "vitest";
import { RESUME_RETRY_MS } from "../src/services/factory/slots";
import { turnLimitError } from "../src/services/sessions/turn-limit";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
afterEach(() => env?.close());

it("tries a builder refused a turn slot again after a wait, not on every tick", async () => {
  env = createFactoryEnv();
  const s = factorySteps(() => env);
  s.enable();
  const created = s.backlogItem();
  await s.tick();
  const builderId = s.item(created.id).builderSessionId as string;
  env.ranTurn(builderId);
  env.repo.update(builderId, (b: Session) => ({ ...b, status: "failed" }));
  env.factory.data.updateItem(created.id, (i) => ({
    ...i,
    stage: "failed",
    failureKind: "infrastructure",
    reason: "The runner went away",
  }));

  let refuse = true;
  let sends = 0;
  const send = env.sessions.send.bind(env.sessions);
  env.sessions.send = (async (...args: Parameters<typeof send>) => {
    if (args[0] !== builderId) return send(...args);
    sends++;
    if (refuse) throw turnLimitError("Waiting for a turn slot (10 at a time): place 11 of 11.");
    return send(...args);
  }) as typeof send;

  for (let i = 0; i < 5; i++) await s.tick();
  expect(sends).toBe(1);
  expect(s.item(created.id).stage).toBe("failed");

  refuse = false;
  env.clock.offsetMs += RESUME_RETRY_MS;
  await s.tick();
  expect(sends).toBe(2);
  expect(s.item(created.id).stage).toBe("building");
});
