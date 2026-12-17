import {
  ModelProviderInput,
  type ModelProviderListResponse,
  type ModelProviderTestResult,
  SetSecretRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/model-providers`: the user's direct model-provider presets (Settings → Providers).
 * Keys are written to the secret store and read back never; a preset in settings.json holds
 * only an env-var name or a keychain marker. Nothing here runs a chat: presets reach agents
 * through their own config.
 */
export function modelProviderRoutes(s: AppServices) {
  return new Hono()
    .get("/", (c) => {
      const body: ModelProviderListResponse = s.modelProviders.list();
      return c.json(body);
    })
    .get("/templates", (c) => c.json(s.modelProviders.list().templates))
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
        return c.json({ query: q, providers: s.modelProviders.searchCatalog(q, limit) });
      },
    )
    .post("/catalog/refresh", async (c) => {
      const status = await s.modelProviders.refreshCatalog();
      return c.json(status);
    })
    .get("/credential-chains", (c) => c.json(s.modelProviders.credentialChains()))
    .get("/keys", async (c) => {
      const presets = Object.keys(s.settings.get().providers.presets);
      const entries = await Promise.all(
        presets.map(async (id) => [id, await s.modelProviders.hasKey(id)] as const),
      );
      return c.json({ keys: Object.fromEntries(entries) });
    })
    .post("/probe-local", async (c) => c.json(await s.modelProviders.probeLocal()))
    .put("/:id", jsonBody(ModelProviderInput), (c) => {
      const preset = s.modelProviders.upsert(c.req.param("id"), c.req.valid("json"));
      announce(s);
      return c.json(preset);
    })
    .delete("/:id", async (c) => {
      await s.modelProviders.remove(c.req.param("id"));
      announce(s);
      return c.json({ ok: true as const });
    })
    .put("/:id/key", jsonBody(SetSecretRequest), async (c) => {
      await s.modelProviders.setKey(c.req.param("id"), c.req.valid("json").value);
      return c.json({ ok: true as const });
    })
    .delete("/:id/key", async (c) => {
      await s.modelProviders.deleteKey(c.req.param("id"));
      return c.json({ ok: true as const });
    })
    .post("/:id/test", async (c) => {
      const result = s.modelProviders.test(c.req.param("id"));
      const body: ModelProviderTestResult = await result;
      announce(s);
      return c.json(body);
    })
    .post("/:id/discover", async (c) => {
      const discovery = await s.modelProviders.discover(c.req.param("id"));
      announce(s);
      return c.json(discovery);
    });
}

/** Settings live in the event log: a preset change reaches every tab like any other. */
function announce(s: AppServices): void {
  s.store.append([
    { type: "settings.updated", sessionId: null, payload: { settings: s.settings.get() } },
  ]);
}
