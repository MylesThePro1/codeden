import { DailyControlSummary } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { dailyControlSummary } from "../services/control-summary";

/**
 * `/api/control`: the Control page's cross-project views (#18, #33). `daily-summary` is
 * today's summary in plain words: what went live, what is stuck and why, and what needs an
 * answer from the owner, per project. Read-only; it invents no state of its own.
 */
export function controlRoutes(s: AppServices) {
  return new Hono().get("/daily-summary", (c) =>
    c.json(
      DailyControlSummary.parse(
        dailyControlSummary({
          factory: s.factory,
          projects: s.projects,
          inbox: s.inbox,
          repo: s.sessionRepo,
          conflicts: s.orchestration.conflicts,
        }),
      ),
    ),
  );
}
