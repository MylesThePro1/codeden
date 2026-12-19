import type { ModelProviderCatalogSearchResponse } from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { queryOf } from "./validate";

/**
 * `/api/model-providers`: the metadata around the providers saved under `/api/routers` (the one
 * settings model): known templates, the bounded Models.dev catalog, localhost probes and
 * credential-chain detection. Keys and saved provider settings stay on the router routes.
 */
export function modelProviderRoutes(s: AppServices) {
  return new Hono()
    .get("/", (c) =>
      c.json({
        templates: s.modelProviders.templates(),
        catalog: s.modelProviders.catalogStatus(),
      }),
    )
    .get("/templates", (c) => c.json(s.modelProviders.templates()))
    .get("/catalog", (c) => c.json(s.modelProviders.catalogStatus()))
    .get(
      "/catalog/search",
      queryOf(
        z.object({
          q: z.string().default(""),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
      ),
      (c) => {
        const { q, limit } = c.req.valid("query");
        const body: ModelProviderCatalogSearchResponse = {
          query: q,
          providers: s.modelProviders.searchCatalog(q, limit),
        };
        return c.json(body);
      },
    )
    .post("/catalog/refresh", async (c) => c.json(await s.modelProviders.refreshCatalog()))
    .get("/credential-chains", (c) => c.json(s.modelProviders.credentialChains()))
    .post("/probe-local", async (c) => c.json(await s.modelProviders.probeLocal()));
}
