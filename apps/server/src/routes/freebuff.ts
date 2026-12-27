import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { readFreebuffChat, readFreebuffChats } from "../services/freebuff/freebuff-chats";
import { listFreebuffTasks, writeFreebuffTask } from "../services/freebuff/freebuff-tasks";
import { jsonBody, queryOf } from "./validate";

const WriteTaskRequest = z.object({
  title: z.string().min(1),
  goal: z.string().min(1),
  filesToRead: z.array(z.string()).optional(),
  steps: z.array(z.string()).optional(),
  checks: z.array(z.string()).optional(),
  done: z.string().optional(),
  issueNumber: z.number().int().positive().optional(),
});

const ChatsQuery = z.object({
  refresh: z.string().optional(),
});

const DetailParams = z.object({
  projectName: z.string().min(1),
  threadId: z.string().min(1),
});

export function freebuffRoutes(s: AppServices) {
  return new Hono()
    .get("/chats", queryOf(ChatsQuery), (c) => {
      const q = c.req.valid("query");
      const force = q.refresh === "1" || q.refresh === "true";
      return c.json(readFreebuffChats(undefined, force));
    })
    .get("/chats/:projectName/:threadId", (c) => {
      const params = DetailParams.parse({
        projectName: c.req.param("projectName"),
        threadId: c.req.param("threadId"),
      });
      return c.json(readFreebuffChat(undefined, params.projectName, params.threadId));
    })
    .get("/projects/:id/tasks", (c) => {
      const project = s.projects.get(c.req.param("id"));
      return c.json({ tasks: listFreebuffTasks(project.path) });
    })
    .post("/projects/:id/tasks", jsonBody(WriteTaskRequest), async (c) => {
      const project = s.projects.get(c.req.param("id"));
      const body = c.req.valid("json");
      const result = writeFreebuffTask(project.path, body);
      let labelled = false;
      let labelReason: string | undefined;
      if (body.issueNumber) {
        try {
          await s.github.labelIssue(project.id, body.issueNumber, {
            add: ["factory:hold"],
            remove: [],
          });
          labelled = true;
        } catch (err) {
          labelled = false;
          labelReason = err instanceof Error ? err.message : String(err);
        }
      }
      return c.json({ ...result, labelled, labelReason }, 201);
    });
}
