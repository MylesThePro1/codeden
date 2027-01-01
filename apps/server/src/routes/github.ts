import {
  CreateGithubIssueRequest,
  GithubCommentRequest,
  GithubLabelRequest,
  GithubListQuery,
  ImportTechDebtRequest,
  MergePrRequest,
  SendWorkQueueItemToPmRequest,
  SetIssueStateRequest,
  StartWorkQueueFactoryItemRequest,
  TriageIssueRequest,
  UpdateTechDebtFindingRequest,
  WorkQueueQuery,
} from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { badRequest } from "../services/errors";
import { jsonBody, queryOf } from "./validate";

function issueNumber(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw badRequest("Issue numbers are positive integers");
  return n;
}

/**
 * `/api/projects/:id/github/*`: synced issues and PRs, issue actions, sync now (§9), and the
 * project's tech debt view with its checklist import and finding states (#201).
 */
export function projectGithubRoutes(s: AppServices) {
  return new Hono()
    .get("/:id/tech-debt", (c) => c.json(s.techDebt.view(c.req.param("id"))))
    .post("/:id/tech-debt/import", jsonBody(ImportTechDebtRequest), (c) =>
      c.json(s.techDebt.importFromIssue(c.req.param("id"), c.req.valid("json").issueNumber)),
    )
    .patch("/:id/tech-debt/findings", jsonBody(UpdateTechDebtFindingRequest), (c) =>
      c.json(s.techDebt.setFindingState(c.req.param("id"), c.req.valid("json"))),
    )
    .get("/:id/github/issues", queryOf(GithubListQuery), async (c) => {
      const q = c.req.valid("query");
      return c.json(await s.github.issuesResponse(c.req.param("id"), q.state, q.limit));
    })
    .get("/:id/github/prs", queryOf(GithubListQuery), async (c) => {
      const q = c.req.valid("query");
      return c.json(await s.github.prsResponse(c.req.param("id"), q.state, q.limit));
    })
    .post("/:id/github/sync", async (c) => {
      await s.github.syncNow(c.req.param("id"));
      return c.json(s.github.syncStatus(c.req.param("id")));
    })
    .post("/:id/github/issues", jsonBody(CreateGithubIssueRequest), async (c) =>
      c.json(await s.github.createIssue(c.req.param("id"), c.req.valid("json")), 201),
    )
    .get("/:id/github/issues/:number", async (c) =>
      c.json(await s.github.getIssue(c.req.param("id"), issueNumber(c.req.param("number")))),
    )
    .post("/:id/github/issues/:number/comments", jsonBody(GithubCommentRequest), async (c) =>
      c.json(
        await s.github.commentOnIssue(
          c.req.param("id"),
          issueNumber(c.req.param("number")),
          c.req.valid("json").body,
          "user",
        ),
        201,
      ),
    )
    .post("/:id/github/issues/:number/state", jsonBody(SetIssueStateRequest), async (c) =>
      c.json(
        await s.github.setIssueState(
          c.req.param("id"),
          issueNumber(c.req.param("number")),
          c.req.valid("json"),
        ),
      ),
    )
    .post("/:id/github/issues/:number/labels", jsonBody(GithubLabelRequest), async (c) =>
      c.json(
        await s.github.labelIssue(
          c.req.param("id"),
          issueNumber(c.req.param("number")),
          c.req.valid("json"),
        ),
      ),
    )
    .post("/:id/github/issues/:number/triage", jsonBody(TriageIssueRequest), async (c) =>
      c.json(
        await s.github.triageIssue(
          c.req.param("id"),
          issueNumber(c.req.param("number")),
          c.req.valid("json"),
        ),
      ),
    );
}

/**
 * `/api/prs/:id` (`<projectId>:<number>`): details, the diff of every changed file, merge, and for
 * a project whose work is kept here, closing it or undoing the merge.
 */
export function prRoutes(s: AppServices) {
  return new Hono()
    .get("/:id", async (c) => c.json(await s.github.getPrDetails(c.req.param("id"))))
    .get("/:id/diff", async (c) => c.json(await s.github.getPrDiff(c.req.param("id"))))
    .post("/:id/merge", jsonBody(MergePrRequest), async (c) =>
      c.json(await s.github.requestMerge(c.req.param("id"), c.req.valid("json"))),
    )
    .post("/:id/close", (c) => c.json(s.github.closePr(c.req.param("id"))))
    .post("/:id/undo", async (c) => c.json(await s.github.undoPr(c.req.param("id"))));
}

/** `/api/sessions/:id/github`: the session's issue and PR status. */
export function sessionGithubRoutes(s: AppServices) {
  return new Hono().get("/:id/github", async (c) =>
    c.json(await s.github.sessionGithub(c.req.param("id"))),
  );
}

/**
 * `/api/github/connection`: whether GitHub is reachable (never returns the token).
 * `/api/github/work-queue`: open issues and PRs from every project in one paged list.
 */
export function githubRoutes(s: AppServices) {
  return new Hono()
    .get("/connection", async (c) => c.json(await s.github.connection()))
    .get("/work-queue", queryOf(WorkQueueQuery), async (c) =>
      c.json(await s.github.workQueue(c.req.valid("query"))),
    )
    .post("/work-queue/send-to-pm", jsonBody(SendWorkQueueItemToPmRequest), async (c) =>
      c.json(await s.github.sendWorkQueueItemToPm(c.req.valid("json"))),
    )
    .post("/work-queue/start-factory-item", jsonBody(StartWorkQueueFactoryItemRequest), async (c) =>
      c.json(await s.github.startWorkQueueFactoryItem(c.req.valid("json"))),
    );
}
