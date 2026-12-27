import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { readFreebuffChats } from "../services/freebuff/freebuff-chats";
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
  root: z.string().optional(),
  refresh: z.string().optional(),
});

export function freebuffRoutes(s: AppServices) {
  return new Hono()
    .get("/chats", queryOf(ChatsQuery), (c) => {
      const q = c.req.valid("query");
      const force = q.refresh === "1" || q.refresh === "true";
      return c.json(readFreebuffChats(q.root, force));
    })
    .get("/projects/:id/tasks", (c) => {
      const project = s.projects.get(c.req.param("id"));
      return c.json({ tasks: listFreebuffTasks(project.path) });
    })
    .post("/projects/:id/tasks", jsonBody(WriteTaskRequest), async (c) => {
      const project = s.projects.get(c.req.param("id"));
      const body = c.req.valid("json");
      const result = writeFreebuffTask(project.path, body);
      if (body.issueNumber) {
        try {
          await s.github.labelIssue(project.id, body.issueNumber, {
            add: ["factory:hold"],
            remove: [],
          });
        } catch {
          // best effort
        }
      }
      return c.json(result, 201);
    });
}
