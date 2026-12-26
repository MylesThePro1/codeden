import {
  FactoryAdmitRequest,
  FactoryDismissRequest,
  FactoryDueRequest,
  FactoryFileFollowUpRequest,
  type FactoryItemResponse,
  type FactoryItemStepTimes,
  type FactoryLessonResponse,
  type FactoryModelScores,
  FactoryOverview,
  FactoryPreview,
  FactoryProofResponse,
  FactoryRetryOptions,
  type FactoryScorecard,
  FactoryScorecardQuery,
  FactoryScreenshots,
  FactorySetTypeRequest,
  FactorySpecDecisionRequest,
  FactorySplitDecisionRequest,
  FactorySpotCheckRequest,
  type FactorySpotCheckResponse,
  type FactoryStepTimes,
  FactoryStepTimesQuery,
  FinishAndPauseResponse,
  KillSwitchRequest,
  PreviewAction,
  PutVisionRequest,
  SetAutonomyModeRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { badRequest, conflict, errorMessage } from "../services/errors";
import { resolveLabelRules } from "../services/factory/agent-choice";
import {
  assertFreeModel,
  resolveFreeModelList,
  withCustomModels,
} from "../services/providers/model-choice";
import { projectEffectiveProviders } from "../services/providers/project-models";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/projects/:id/...`: autonomy mode, vision, the factory panel and its controls (§10.1).
 * Mounted under `/projects`. `factory/scout` is "Run scout now": 409 `scout_unavailable` with
 * the reason when no round can start. `kill-switch` takes `mode` (`now`, the default, or
 * `drain`: finish the work in flight, then stop; with `resumeAfterRestart`, safe restart #18:
 * the loop resumes by itself when CodeDen next starts); `factory/resume` also cancels a drain.
 * `factory/reset-budget` is the user's **Reset budget**: today's spend so far stops counting
 * toward today's daily budget (Usage and the digest still report the whole day); a loop paused
 * for the daily budget runs again. No agent tool calls it.
 * `DELETE factory/lessons/:lessonId` forgets a lesson (404 `lesson_not_found`).
 * `follow-ups/file` is "File issue" for one review follow-up of a merged item (and "File now" on
 * the scout's held list); `follow-ups/dismiss` drops a held one (409 `follow_up_filed` once filed).
 * `items/:itemId/spec` approves a feature's spec or asks for changes (409 `spec_not_pending`
 * unless it waits for approval).
 * `items/:itemId/split` confirms or rejects a proposed split (#649: 409 `split_not_pending`
 * unless one waits; confirming files the child issues, rejecting keeps the issue whole).
 * `factory/scorecard?days=7|30|90` (30 by default) is the scorecard by builder and reviewer.
 * `GET /api/factory/model-scores?days=7|30|90` (30 by default, #35) is the Control page's
 * model scores: accepted, sent back and failed per provider and model across every project,
 * builder and reviewer separate, from the same counted items.
 * `factory/step-times?range=7d|30d|all` (30 days by default) is the time per step of each
 * pipeline; `items/:itemId/step-times` is one item's, all time.
 * `items/:itemId/spot-check` records a person's spot-check of a merge (409
 * `spot_check_not_pending` unless one waits); `spot-check/file-issue` files the follow-up issue of
 * a problem recorded without one (409 `spot_check_not_problem` or `spot_check_issue_filed`).
 * `items/:itemId/due` sets or clears an item's due date (#31): `{ dueAt }`, null to clear.
 */
export function projectFactoryRoutes(s: AppServices) {
  const f = s.factory;
  return new Hono()
    .get("/:id/factory/preview", (c) =>
      c.json(FactoryPreview.parse(s.previews.status(c.req.param("id")))),
    )
    .post("/:id/factory/preview", jsonBody(PreviewAction), async (c) => {
      // Theirs to stop: the tutorial, which starts its app by itself, has to know.
      s.tutorial.appRunByPerson(c.req.param("id"), c.req.valid("json"));
      return c.json(
        FactoryPreview.parse(await s.previews.act(c.req.param("id"), c.req.valid("json"))),
      );
    })
    .get("/:id/factory", async (c) => c.json(await f.status(c.req.param("id"))))
    .put("/:id/autonomy", jsonBody(SetAutonomyModeRequest), async (c) => {
      const req = c.req.valid("json");
      // The builder and reviewer model lists are checked like a role's (full ids stored, a
      // bare name matched or refused with suggestions); a provider the runner doesn't have
      // (yet) can't be judged and is left as it is.
      const tuning = req.tuning;
      if (
        tuning &&
        (tuning.builderModels ||
          tuning.reviewerModels ||
          tuning.builderLabelRules ||
          tuning.builderModel ||
          tuning.docsBuilderModel ||
          tuning.scoutModel ||
          tuning.reviewerModel ||
          tuning.builderProvider ||
          tuning.docsBuilderProvider ||
          tuning.scoutProvider ||
          tuning.reviewerProvider)
      ) {
        let loaded = withCustomModels(s.runner.providers(), s.settings.get().models.custom);
        try {
          loaded = withCustomModels(
            await projectEffectiveProviders(
              s.runner,
              s.projects.get(c.req.param("id")),
              s.runner.providers(),
            ),
            s.settings.get().models.custom,
          );
        } catch {
          // No such project (setMode will refuse it): the global catalog judges.
        }
        if (loaded.length > 0) {
          try {
            if (tuning.builderModels)
              tuning.builderModels = resolveFreeModelList(
                loaded,
                tuning.builderModels,
                "Builder model",
              );
            if (tuning.reviewerModels)
              tuning.reviewerModels = resolveFreeModelList(
                loaded,
                tuning.reviewerModels,
                "Reviewer model",
              );
            // Builder label rules are named in their refusals ("Builder label rule “ui”: …"):
            // an unknown provider or model must not save and only surface as a fallback later.
            if (tuning.builderLabelRules)
              tuning.builderLabelRules = resolveLabelRules(loaded, tuning.builderLabelRules);
            const singles: [string, string | null | undefined, string | null | undefined][] = [
              ["Builder", tuning.builderProvider, tuning.builderModel],
              ["Docs builder", tuning.docsBuilderProvider, tuning.docsBuilderModel],
              ["Scout", tuning.scoutProvider, tuning.scoutModel],
              ["Reviewer", tuning.reviewerProvider, tuning.reviewerModel],
            ];
            for (const [what, provider, model] of singles) {
              if (!provider || provider === "auto") continue;
              assertFreeModel(loaded, { provider, model: model ?? null }, `${what} model`);
            }
            for (const rule of tuning.builderLabelRules ?? [])
              assertFreeModel(
                loaded,
                { provider: rule.provider, model: rule.model ?? null },
                `Builder label rule “${rule.label}”`,
              );
          } catch (error) {
            const code = (error as { code?: string }).code;
            throw badRequest(
              errorMessage(error),
              code === "unknown_provider"
                ? "unknown_provider"
                : code === "unknown_model"
                  ? "unknown_model"
                  : "model_not_free",
            );
          }
        }
      }
      return c.json(await f.setMode(c.req.param("id"), req));
    })
    .get("/:id/vision", (c) => c.json(f.vision(c.req.param("id"))))
    .put("/:id/vision", jsonBody(PutVisionRequest), async (c) => {
      const { contents, expected } = c.req.valid("json");
      const now = f.vision(c.req.param("id"));
      if (expected !== undefined && expected !== (now.exists ? now.contents : null)) {
        throw conflict("The file changed since it was loaded", "file_changed");
      }
      return c.json(await f.putVision(c.req.param("id"), contents));
    })
    .post("/:id/kill-switch", jsonBody(KillSwitchRequest), async (c) => {
      const { on, mode, drainLimitMin, resumeAfterRestart } = c.req.valid("json");
      return c.json(
        await f.setKillSwitch(c.req.param("id"), on, { mode, drainLimitMin, resumeAfterRestart }),
      );
    })
    .post("/:id/factory/resume", async (c) => c.json(await f.resume(c.req.param("id"))))
    .post("/:id/factory/reset-budget", async (c) => {
      await f.resetBudget(c.req.param("id"));
      return c.json(await f.status(c.req.param("id")));
    })
    .post("/:id/factory/tick", async (c) => {
      await f.checkNow(c.req.param("id"));
      return c.json(await f.status(c.req.param("id")));
    })
    .post("/:id/factory/scout", async (c) => {
      await f.runScout(c.req.param("id"));
      return c.json(await f.status(c.req.param("id")));
    })
    .post("/:id/factory/digest", async (c) => c.json(await f.digestNow(c.req.param("id"))))
    .get("/:id/factory/screenshots", (c) =>
      c.json(FactoryScreenshots.parse(s.artifacts.factoryScreenshots(c.req.param("id")))),
    )
    .get("/:id/factory/scorecard", queryOf(FactoryScorecardQuery), async (c) =>
      c.json<FactoryScorecard>(await f.scorecard(c.req.param("id"), c.req.valid("query").days)),
    )
    .get("/:id/factory/step-times", queryOf(FactoryStepTimesQuery), (c) =>
      c.json<FactoryStepTimes>(f.stepTimes(c.req.param("id"), c.req.valid("query").range)),
    )
    .get("/:id/factory/items/:itemId/step-times", (c) =>
      c.json<FactoryItemStepTimes>(f.itemStepTimes(c.req.param("id"), c.req.param("itemId"))),
    )
    .get("/:id/factory/items/:itemId", async (c) => {
      const id = c.req.param("id");
      return c.json<FactoryItemResponse>(
        await f.itemResponse(id, f.item(id, c.req.param("itemId"))),
      );
    })
    .post("/:id/factory/admit", jsonBody(FactoryAdmitRequest), async (c) => {
      const id = c.req.param("id");
      const item = await f.admit(id, c.req.valid("json"), "user");
      return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
    })
    .post("/:id/factory/set-type", jsonBody(FactorySetTypeRequest), async (c) => {
      const id = c.req.param("id");
      const item = await f.setType(id, c.req.valid("json"), "user");
      return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
    })
    .post("/:id/factory/items/:itemId/retry", jsonBody(FactoryRetryOptions), async (c) => {
      const id = c.req.param("id");
      const item = f.retry(id, c.req.param("itemId"), c.req.valid("json").mode);
      return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
    })
    .post("/:id/factory/items/:itemId/dismiss", jsonBody(FactoryDismissRequest), async (c) => {
      const id = c.req.param("id");
      const item = f.dismiss(id, c.req.param("itemId"), c.req.valid("json"), "user");
      return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
    })
    .post("/:id/factory/items/:itemId/due", jsonBody(FactoryDueRequest), async (c) => {
      const id = c.req.param("id");
      const item = await f.setDue(id, c.req.param("itemId"), c.req.valid("json"));
      return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
    })
    .post("/:id/factory/items/:itemId/spec", jsonBody(FactorySpecDecisionRequest), async (c) => {
      const id = c.req.param("id");
      const item = await f.decideSpec(id, c.req.param("itemId"), c.req.valid("json"));
      return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
    })
    .post("/:id/factory/items/:itemId/split", jsonBody(FactorySplitDecisionRequest), async (c) => {
      const id = c.req.param("id");
      const item = await f.decideSplit(id, c.req.param("itemId"), c.req.valid("json"));
      return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
    })
    .post("/:id/factory/items/:itemId/spot-check", jsonBody(FactorySpotCheckRequest), async (c) =>
      c.json<FactorySpotCheckResponse>(
        await f.decideSpotCheck(c.req.param("id"), c.req.param("itemId"), c.req.valid("json")),
      ),
    )
    .post("/:id/factory/items/:itemId/spot-check/file-issue", async (c) =>
      c.json<FactorySpotCheckResponse>(
        await f.fileSpotCheckIssue(c.req.param("id"), c.req.param("itemId")),
      ),
    )
    .delete("/:id/factory/lessons/:lessonId", (c) =>
      c.json<FactoryLessonResponse>({
        lesson: f.forgetLesson(c.req.param("id"), c.req.param("lessonId")),
      }),
    )
    .post(
      "/:id/factory/items/:itemId/follow-ups/file",
      jsonBody(FactoryFileFollowUpRequest),
      async (c) => {
        const id = c.req.param("id");
        const item = await f.fileFollowUp(id, c.req.param("itemId"), c.req.valid("json").index);
        return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
      },
    )
    .post(
      "/:id/factory/items/:itemId/follow-ups/dismiss",
      jsonBody(FactoryFileFollowUpRequest),
      async (c) => {
        const id = c.req.param("id");
        const itemId = c.req.param("itemId");
        const item = await f.dismissFollowUp(id, itemId, c.req.valid("json").index);
        return c.json<FactoryItemResponse>(await f.itemResponse(id, item));
      },
    );
}

/**
 * `/api/factory`: the global kill switch (Stop now only: 400 `drain_per_project` for a drain),
 * **Finish and pause** for every factory project at once (safe restart, #18), the Control
 * page's proof (finished work with its checks, #30), its model scores (#35) and its
 * Giga-Factory overview (every factory project as one light row, upstream #573).
 */
export function factoryRoutes(s: AppServices) {
  return (
    new Hono()
      .get("/overview", (c) => c.json(FactoryOverview.parse(s.factory.overview())))
      .get("/model-scores", queryOf(FactoryScorecardQuery), (c) =>
        c.json<FactoryModelScores>(s.factory.modelScores(c.req.valid("query").days)),
      )
      .post("/kill-switch", jsonBody(KillSwitchRequest), async (c) => {
        const { on, mode, resumeAfterRestart } = c.req.valid("json");
        return c.json(await s.factory.setGlobalKillSwitch(on, mode, resumeAfterRestart));
      })
      .post("/finish-and-pause", async (c) =>
        c.json(FinishAndPauseResponse.parse(await s.factory.finishAndPause())),
      )
      // Proof (#30): finished work across projects with its recorded checks and merged-vs-live.
      .get("/proof", (c) => c.json(FactoryProofResponse.parse(s.factory.proof())))
  );
}
