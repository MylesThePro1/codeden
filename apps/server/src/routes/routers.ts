import {
  RouterCreateInput,
  type RouterListResponse,
  type RouterResponse,
  type RouterTestResult,
  RouterUpdateInput,
} from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { jsonBody } from "./validate";

/**
 * `/api/routers`: the user's OpenAI-compatible routers (FreeLLMAPI, 9Router, LiteLLM…).
 * Their API keys go in through these routes and into the OS keychain; no response ever
 * carries one back (only `hasApiKey`).
 */
export function routerRoutes(s: AppServices) {
  return new Hono()
    .get("/", async (c) => {
      const body: RouterListResponse = { routers: await s.routers.list() };
      return c.json(body);
    })
    .post("/", jsonBody(RouterCreateInput), async (c) => {
      const body: RouterResponse = { router: await s.routers.create(c.req.valid("json")) };
      return c.json(body, 201);
    })
    .patch("/:id", jsonBody(RouterUpdateInput), async (c) => {
      const body: RouterResponse = {
        router: await s.routers.update(c.req.param("id"), c.req.valid("json")),
      };
      return c.json(body);
    })
    .delete("/:id", async (c) => {
      await s.routers.remove(c.req.param("id"));
      return c.json({ ok: true as const });
    })
    .post("/:id/test", async (c) => {
      const body: RouterTestResult = await s.routers.test(c.req.param("id"));
      return c.json(body);
    });
}
