import type { ModelInfo, RouterRuntime } from "@codeden/contracts";

/**
 * Provider/model routers (FreeLLMAPI, 9Router, LiteLLM…) as OpenCode custom providers.
 *
 * CodeDen runs agent CLIs rather than calling model APIs itself, so a router plugs in through
 * the agent that already speaks OpenAI-compatible endpoints: OpenCode. Each router becomes a
 * `provider.<id>` entry of the inline config CodeDen gives every OpenCode server it starts
 * (probe, session, utility), so its models are listed and run as `<router>/<model>`.
 */

/** The provider config key OpenCode reads (its long-standing `provider` map, still served by v2). */
export const ROUTER_PROVIDER_KEY = "provider";

/** OpenCode's runtime for an OpenAI-compatible endpoint. */
export const OPENAI_COMPATIBLE_PACKAGE = "@ai-sdk/openai-compatible";

/**
 * The `provider` map for the user's routers, or `{}` without any. Each model is named with its
 * full CodeDen id (`<router>/<model>`), so the picker shows exactly what runs.
 *
 * The API key goes into the inline config (`OPENCODE_CONFIG_CONTENT`), which the env-guard
 * plugin keeps out of the agent's shell commands: it never reaches a file, a transcript or a log.
 */
export function routerProviderConfig(routers: readonly RouterRuntime[]): Record<string, unknown> {
  if (routers.length === 0) return {};
  const provider: Record<string, unknown> = {};
  for (const router of routers) {
    provider[router.id] = {
      name: router.name,
      npm: OPENAI_COMPATIBLE_PACKAGE,
      options: {
        baseURL: router.baseUrl,
        ...(router.apiKey ? { apiKey: router.apiKey } : {}),
      },
      models: Object.fromEntries(
        router.models.map((model) => [
          model.id,
          {
            name: `${router.id}/${model.id}`,
            ...(model.contextWindow ? { limit: { context: model.contextWindow } } : {}),
          },
        ]),
      ),
    };
  }
  return { [ROUTER_PROVIDER_KEY]: provider };
}

/**
 * Why each router's models can't run now, by OpenCode provider id, for the model list's
 * per-model availability (#61): a router whose last discovery failed is marked unavailable
 * with that named error instead of looking ready. Healthy routers are left out.
 */
export function routerUnavailability(
  routers: readonly RouterRuntime[],
): Record<string, NonNullable<ModelInfo["unavailable"]>> {
  const out: Record<string, NonNullable<ModelInfo["unavailable"]>> = {};
  for (const router of routers) {
    if (!router.modelsError) continue;
    out[router.id] = { reason: `${router.name}: ${router.modelsError}` };
  }
  return out;
}

/** The routers' ids, for the settings a provider reports back. */
export function routerIds(routers: readonly RouterRuntime[]): string[] {
  return routers.map((router) => router.id);
}
