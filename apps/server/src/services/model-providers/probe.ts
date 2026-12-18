import type {
  ModelProviderAuthHeader,
  ModelProviderHealthState,
  ModelProviderKind,
  ModelProviderModel,
  ModelProviderTemplate,
} from "@codeden/contracts";
import { listModels, type ModelEndpoint, ModelProviderError } from "@codeden/providers";

/** Short: a local server either answers at once or isn't the one at that port. */
export const LOCAL_PROBE_TIMEOUT_MS = 1_500;
/** Long enough for a distant endpoint, short enough that a settings page never hangs. */
export const REMOTE_PROBE_TIMEOUT_MS = 10_000;

export interface ProbeResult {
  state: ModelProviderHealthState;
  message: string;
  models: ModelProviderModel[];
  httpStatus?: number;
  latencyMs: number;
}

export interface ProbeOptions {
  apiKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Extra non-secret headers (an Azure api-version, a router's header). */
  headers?: Record<string, string>;
}

/** What a probe needs to know about an endpoint (a saved provider or a template). */
export interface ProbeTarget {
  kind: ModelProviderKind;
  baseUrl: string;
  authHeader?: ModelProviderAuthHeader;
  local?: boolean;
  name: string;
}

/** A target as a model endpoint (its key held in memory for this call only). */
export function endpointFor(target: ProbeTarget, opts: ProbeOptions = {}): ModelEndpoint {
  return {
    kind: target.kind,
    baseUrl: target.baseUrl,
    ...(target.authHeader ? { authHeader: target.authHeader } : {}),
    ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
    ...(opts.headers ? { headers: opts.headers } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    timeoutMs: opts.timeoutMs ?? REMOTE_PROBE_TIMEOUT_MS,
  };
}

/**
 * Read a preset's model list, classifying what happened. The message is for the user and names
 * the state: a local server that isn't running, something else on the port, a key that is
 * missing or refused, an endpoint out of reach.
 */
export async function probePreset(
  preset: ProbeTarget,
  opts: ProbeOptions = {},
): Promise<ProbeResult> {
  const started = Date.now();
  const timeoutMs =
    opts.timeoutMs ?? (preset.local ? LOCAL_PROBE_TIMEOUT_MS : REMOTE_PROBE_TIMEOUT_MS);
  try {
    const models = await listModels(endpointFor(preset, { ...opts, timeoutMs }));
    return {
      state: "ready",
      message:
        models.length > 0
          ? `Connected: ${models.length} model${models.length === 1 ? "" : "s"} listed`
          : "Connected, but the endpoint lists no models",
      models: models.map((m) => ({
        id: m.id,
        ...(m.label ? { label: m.label } : {}),
        ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
      })),
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    const local = preset.local === true;
    const state = stateForError(error, local);
    const detail = error instanceof ModelProviderError ? error.message : "unknown error";
    return {
      state,
      message: messageFor(state, { ...preset, local }, detail),
      models: [],
      ...(error instanceof ModelProviderError && error.opts.status !== undefined
        ? { httpStatus: error.opts.status }
        : {}),
      latencyMs: Date.now() - started,
    };
  }
}

/** The named state for a failed request: auth, wrong port, not running, unreachable, … */
export function stateForError(error: unknown, local: boolean): ModelProviderHealthState {
  if (!(error instanceof ModelProviderError)) return "unreachable";
  if (error.code === "auth") return "auth";
  if (error.code === "rate-limited") return "rate-limited";
  if (local) {
    // Something answered, but not with a model list: another service on that port.
    if (error.code === "bad-response" || error.code === "not-found") return "wrong-port";
    return "not-running";
  }
  if (error.code === "bad-response" || error.code === "unsupported") return "unsupported";
  return "unreachable";
}

function messageFor(
  state: ModelProviderHealthState,
  preset: { name: string; baseUrl: string; local: boolean },
  detail: string,
): string {
  const at = preset.baseUrl;
  switch (state) {
    case "auth":
      return `${preset.name} refused the key: check it in Settings → Providers (${detail})`;
    case "wrong-port":
      return `Something answers at ${at}, but it isn't ${preset.name}'s API: check the port (${detail})`;
    case "not-running":
      return `${preset.name} isn't running at ${at}: start it and try again (${detail})`;
    case "rate-limited":
      return `${preset.name} is rate-limited right now: try again later (${detail})`;
    case "unsupported":
      return `${preset.name} answered, but not in the shape its preset declares (${detail})`;
    case "ready":
      return "Connected";
    default:
      return `${preset.name} can't be reached at ${at} (${detail})`;
  }
}

/** Probe one local template's default endpoint: ready, not running, wrong port or auth. */
export async function probeLocalTemplate(
  template: Pick<ModelProviderTemplate, "id" | "name" | "kind" | "baseUrl" | "authHeader">,
  opts: ProbeOptions = {},
): Promise<ProbeResult & { templateId: string }> {
  if (!template.baseUrl) {
    return {
      templateId: template.id,
      state: "unsupported",
      message: `${template.name} has no default local address`,
      models: [],
      latencyMs: 0,
    };
  }
  const result = await probePreset(
    {
      kind: template.kind,
      baseUrl: template.baseUrl,
      authHeader: template.authHeader,
      local: true,
      name: template.name,
    },
    { ...opts, timeoutMs: opts.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS },
  );
  return { templateId: template.id, ...result };
}

/**
 * The stored base URL: no trailing slash, and the wire shape's version segment (`/v1`, or
 * `/v1beta` for Gemini) added when the URL has no path. The agent's provider config gets the
 * same URL the discovery request uses, so a bare host works for both.
 */
export function normalizeBaseUrl(
  baseUrl: string,
  kind: ModelProviderKind = "openai-compatible",
): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  try {
    const url = new URL(trimmed);
    if (url.pathname === "" || url.pathname === "/") {
      url.pathname = kind === "gemini-native" ? "/v1beta" : "/v1";
      return url.toString().replace(/\/+$/, "");
    }
  } catch {
    // The service rejects an invalid URL next; keep the text as given.
  }
  return trimmed;
}

/** A preset's kind is the shape its base URL speaks; this names it in messages. */
export function kindName(kind: ModelProviderKind): string {
  if (kind === "anthropic-native") return "Anthropic Messages";
  if (kind === "gemini-native") return "Google Gemini";
  return "OpenAI-compatible";
}
