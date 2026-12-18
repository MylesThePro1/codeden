import { z } from "zod";
import { ProviderId } from "./common";
import {
  ModelProviderAuthHeader,
  ModelProviderCacheSupport,
  ModelProviderCredential,
  ModelProviderKind,
} from "./model-providers";

/**
 * Provider/model routers (FreeLLMAPI, 9Router, LiteLLM, a local gateway…): OpenAI-compatible
 * endpoints the user adds in Settings → Providers → Routers. CodeDen offers each one through
 * OpenCode as a custom provider, so its models appear as `<router>/<model>` full ids and run
 * through OpenCode's existing OpenAI-compatible transport.
 *
 * A router's API key is never part of these shapes: it lives in the OS keychain
 * (`router.<id>.apiKey`, `secret-keys.ts`).
 */

/** A model a router lists, from its OpenAI-compatible `GET /models` answer. */
export const RouterModel = z.object({
  /** The router's own model id, used after the router id: `<router>/<id>`. */
  id: z.string().min(1).max(200),
  /** A display name the router reports, when it differs from the id. */
  label: z.string().min(1).max(200).optional(),
  /** Context window the router reports, when it does. */
  contextWindow: z.int().positive().optional(),
});
export type RouterModel = z.infer<typeof RouterModel>;

/**
 * One model provider in the user's settings (a router, a direct API, a local server). Non-secret
 * only: the id prefixes its models, and the last model list is kept so the picker still shows
 * something while the endpoint is down. A router is the `openai-compatible` case.
 */
export const RouterConfig = z.object({
  /** Stable id (`[a-z][a-z0-9-]*`), made from the name when the provider is added. */
  id: ProviderId,
  name: z.string().trim().min(1).max(100),
  /** The API root, e.g. `https://router.example/v1` or `http://127.0.0.1:11434/v1`. */
  baseUrl: z.url(),
  /** Which wire shape it speaks (`ModelProviderKind`); absent means OpenAI-compatible. */
  kind: ModelProviderKind.optional(),
  /** Which header carries its key; absent means a bearer token. */
  authHeader: ModelProviderAuthHeader.optional(),
  /** Where its key comes from; absent means the OS keychain (the router rail's key). */
  credential: ModelProviderCredential.optional(),
  /** Off: its models leave every list, like a provider turned off. Absent means on. */
  enabled: z.boolean().optional(),
  /** A server on this machine: probed on localhost, usually no key. */
  local: z.boolean().optional(),
  /** The models `GET {baseUrl}/models` last listed (or the user listed). */
  models: z.array(RouterModel).default([]),
  /** When the models were last read; null when never. */
  modelsAt: z.iso.datetime().nullable().default(null),
  /** Why the last read failed, in words for the user; null when it worked or never ran. */
  modelsError: z.string().nullable().default(null),
});
export type RouterConfig = z.infer<typeof RouterConfig>;

/**
 * A router as the runner gets it (`provider.configure`): its models to configure in OpenCode,
 * and its API key in memory only, never written anywhere.
 */
export const RouterRuntime = RouterConfig.extend({
  apiKey: z.string().min(1).max(10_000).optional(),
});
export type RouterRuntime = z.infer<typeof RouterRuntime>;

/** `POST /api/routers`: the fields the user sets when adding one. */
export const RouterCreateInput = z.object({
  name: z.string().trim().min(1).max(100),
  baseUrl: z.url(),
  /** Which wire shape it speaks; default OpenAI-compatible. */
  kind: ModelProviderKind.optional(),
  authHeader: ModelProviderAuthHeader.optional(),
  /** Where the key comes from (default: the OS keychain). */
  credential: ModelProviderCredential.optional(),
  /** A server on this machine. */
  local: z.boolean().optional(),
  /** Stored in the OS keychain, never echoed back. */
  apiKey: z.string().min(1).max(10_000).optional(),
  /** Models to use instead of discovery (a router with no `/models` endpoint). */
  models: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
});
export type RouterCreateInput = z.infer<typeof RouterCreateInput>;

/** `PATCH /api/routers/:id`: omitted fields stay as they are (an omitted key is kept). */
export const RouterUpdateInput = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  baseUrl: z.url().optional(),
  kind: ModelProviderKind.optional(),
  authHeader: ModelProviderAuthHeader.optional(),
  credential: ModelProviderCredential.optional(),
  enabled: z.boolean().optional(),
  local: z.boolean().optional(),
  /** A new key, replacing the stored one. */
  apiKey: z.string().min(1).max(10_000).optional(),
  /** Models to use instead of discovery; `[]` clears them. */
  models: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
});
export type RouterUpdateInput = z.infer<typeof RouterUpdateInput>;

/**
 * A provider as the UI sees it: its settings, whether a key is stored (never the key), and
 * what its wire shape reports about prompt caching (derived from `kind`).
 */
export const RouterView = RouterConfig.extend({
  hasApiKey: z.boolean(),
  cacheSupport: ModelProviderCacheSupport.optional(),
});
export type RouterView = z.infer<typeof RouterView>;

/** `GET /api/routers`. */
export const RouterListResponse = z.object({ routers: z.array(RouterView) });
export type RouterListResponse = z.infer<typeof RouterListResponse>;

/** `POST /api/routers`, `PATCH /api/routers/:id`: the saved router. */
export const RouterResponse = z.object({ router: RouterView });
export type RouterResponse = z.infer<typeof RouterResponse>;

/** `POST /api/routers/:id/test`: what the router's `/models` answered. */
export const RouterTestResult = z.object({
  ok: z.boolean(),
  /** The models read, when it answered. */
  models: z.array(RouterModel).default([]),
  /** Why it failed, in words for the user. */
  error: z.string().optional(),
  latencyMs: z.int().nonnegative().optional(),
});
export type RouterTestResult = z.infer<typeof RouterTestResult>;
