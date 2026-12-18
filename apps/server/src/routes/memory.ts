import {
  ListMemoryQuery,
  type MemoryEntriesResponse,
  UpdateMemoryEntryRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/memory` (#84): a project's staged/durable memory entries. Staged entries are
 * inspectable and editable; approving one promotes it to durable memory (recalled by later
 * sessions in the project), rejecting drops it. No entry is promoted automatically.
 */
export function memoryRoutes(s: AppServices) {
  return new Hono()
    .get("/", queryOf(ListMemoryQuery), (c) => {
      const body: MemoryEntriesResponse = { entries: s.memory.list(c.req.valid("query")) };
      return c.json(body);
    })
    .get("/:id", (c) => c.json(s.memory.get(c.req.param("id"))))
    .patch("/:id", jsonBody(UpdateMemoryEntryRequest), (c) =>
      c.json(s.memory.update(c.req.param("id"), c.req.valid("json"))),
    )
    .post("/:id/approve", (c) => c.json(s.memory.approve(c.req.param("id"))))
    .post("/:id/reject", (c) => c.json(s.memory.reject(c.req.param("id"))));
}
