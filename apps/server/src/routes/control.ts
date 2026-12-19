import {
  DailyControlSummary,
  ListDecisionsResponse,
  RecordDecisionRequest,
  RecordDecisionResponse,
} from "@codeden/contracts";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { dailyControlSummary } from "../services/control-summary";

/**
 * `/api/control`: the Control page's cross-project views (#18, #33). `daily-summary` is
 * today's summary in plain words: what went live, what is stuck and why, and what needs an
 * answer from the owner, per project. Decisions are owner-recorded rules followed by every
 * session (#216). Read-only except recording a decision (owner action, no agent MCP tool).
 */
export function controlRoutes(s: AppServices) {
  return new Hono()
    .get("/daily-summary", (c) =>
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
    )
    .get("/decisions", zValidator("query", z.object({ projectId: z.string().optional() })), (c) => {
      const { projectId } = c.req.valid("query");
      return c.json(ListDecisionsResponse.parse(s.decisions.list(projectId)));
    })
    .post("/decisions", zValidator("json", RecordDecisionRequest), (c) => {
      const body = c.req.valid("json");
      const result = s.decisions.record(body);
      return c.json(RecordDecisionResponse.parse(result), 201);
    });
}
