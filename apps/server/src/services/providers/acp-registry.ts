import {
  type AcpRegistryEntry,
  type AcpRegistryResponse,
  ACP_REGISTRY_LIMITS as LIMITS,
} from "@codeden/contracts";
import { z } from "zod";
import { isPrivateAddressError, publicFetch } from "../../network/public-fetch";
import { ServiceError } from "../errors";

/**
 * The ACP Registry, read once with a bounded https fetch and normalized to the command line
 * the Add ACP agent form pre-fills. Nothing here downloads or runs an agent: the person
 * installs the CLI and saves the form themselves.
 */

/** The registry document's platform name for a Node platform/arch, e.g. `linux-x86_64`. */
export function registryPlatform(platform: string = process.platform, arch: string = process.arch) {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "darwin" : platform;
  const cpu = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : arch;
  return `${os}-${cpu}`;
}

const Package = z.object({
  package: z.string().trim().min(1).max(300),
  args: z.array(z.string().max(1000)).max(100).optional(),
});

const Binary = z.object({
  cmd: z.string().trim().min(1).max(500),
  args: z.array(z.string().max(1000)).max(100).optional(),
});

const Distribution = z.object({
  npx: Package.optional(),
  uvx: Package.optional(),
  binary: z.record(z.string(), Binary).optional(),
});

const RawEntry = z.object({
  id: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(100),
  version: z.string().trim().min(1).max(50),
  description: z.string().max(2000).optional(),
  license: z.string().max(100).optional(),
  distribution: Distribution,
});

const RawRegistry = z.object({ agents: z.array(z.unknown()) });

const ProviderIdPattern = /^[a-z][a-z0-9-]{0,39}$/;

/** The command/args an entry runs on `platformKey`, preferring npx/uvx over a platform binary. */
function commandOf(
  distribution: z.infer<typeof Distribution>,
  platformKey: string,
): Pick<AcpRegistryEntry, "command" | "args" | "distribution"> | undefined {
  if (distribution.npx) {
    const { package: pkg, args = [] } = distribution.npx;
    return { distribution: "npx", command: "npx", args: ["-y", pkg, ...args] };
  }
  if (distribution.uvx) {
    const { package: pkg, args = [] } = distribution.uvx;
    return { distribution: "uvx", command: "uvx", args: [pkg, ...args] };
  }
  const binary = distribution.binary?.[platformKey];
  if (binary) return { distribution: "binary", command: binary.cmd, args: binary.args ?? [] };
  return undefined;
}

/**
 * Normalize a registry document to its usable entries for `platformKey` (the current
 * platform by default). Invalid or incomplete entries, and entries with no distribution for
 * this platform, are skipped rather than failing the list.
 */
export function parseAcpRegistry(
  raw: unknown,
  platformKey: string = registryPlatform(),
): AcpRegistryEntry[] {
  const parsed = RawRegistry.safeParse(raw);
  if (!parsed.success) throw new ServiceError(502, "acp_registry_invalid", "bad registry");
  const entries: AcpRegistryEntry[] = [];
  const seen = new Set<string>();
  for (const item of parsed.data.agents) {
    if (entries.length >= LIMITS.maxEntries) break;
    const entry = RawEntry.safeParse(item);
    if (!entry.success) continue;
    const { id, name, version, description = "", license = "", distribution } = entry.data;
    if (!ProviderIdPattern.test(id) || id === "auto" || seen.has(id)) continue;
    const command = commandOf(distribution, platformKey);
    if (!command) continue;
    seen.add(id);
    entries.push({ id, name, version, description, license, ...command });
  }
  return entries;
}

/** Why a fetch of the registry got no answer. */
function unavailable(why: string): ServiceError {
  return new ServiceError(502, "acp_registry_unavailable", why);
}

/** The body, refused past `maxBytes` (declared length first, then as it arrives). */
async function readCapped(res: Response, signal: AbortSignal): Promise<string> {
  if (Number(res.headers.get("content-length") ?? 0) > LIMITS.maxBytes) {
    await res.body?.cancel();
    throw unavailable("The ACP Registry is larger than CodeDen reads");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of res.body ?? []) {
      total += chunk.length;
      if (total > LIMITS.maxBytes)
        throw unavailable("The ACP Registry is larger than CodeDen reads");
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw unavailable(signal.aborted ? "The ACP Registry did not answer in time" : "Read failed");
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** GET the fixed registry URL: https only, public addresses only, manual redirects, capped. */
async function download(doFetch: typeof fetch): Promise<unknown> {
  const signal = AbortSignal.timeout(LIMITS.timeoutMs);
  let url = new URL(LIMITS.url);
  for (let redirects = 0; ; redirects++) {
    let res: Response;
    try {
      res = await doFetch(url, {
        redirect: "manual",
        signal,
        headers: { "user-agent": "codeden", accept: "application/json" },
      });
    } catch (error) {
      if (isPrivateAddressError(error)) {
        throw unavailable("The ACP Registry resolved to a private address");
      }
      throw unavailable(
        signal.aborted
          ? `The ACP Registry didn't answer within ${LIMITS.timeoutMs / 1000} seconds`
          : "Couldn't reach the ACP Registry",
      );
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) {
      if (!res.ok) {
        await res.body?.cancel();
        throw unavailable(`The ACP Registry answered ${res.status} ${res.statusText}`.trim());
      }
      const text = await readCapped(res, signal);
      try {
        return JSON.parse(text);
      } catch {
        throw unavailable("The ACP Registry sent something CodeDen couldn't read");
      }
    }
    await res.body?.cancel();
    if (redirects >= LIMITS.maxRedirects) {
      throw unavailable(`The ACP Registry redirected more than ${LIMITS.maxRedirects} times`);
    }
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      throw unavailable("The ACP Registry redirected to something that isn't a link");
    }
    if (next.protocol !== "https:") {
      throw unavailable("The ACP Registry redirected to a link that isn't https");
    }
    url = next;
  }
}

interface CacheEntry {
  at: number;
  value: AcpRegistryResponse;
}

let cache: CacheEntry | undefined;
let inFlight: Promise<AcpRegistryResponse> | undefined;

export interface AcpRegistryOptions {
  /** The downloader (tests script it); `publicFetch` otherwise. */
  fetch?: typeof fetch;
  /** The current time (tests pin it); `Date.now` otherwise. */
  now?: () => number;
  /** The platform key to normalize for (tests pass one); the current machine otherwise. */
  platform?: string;
}

/** The normalized ACP Registry, cached for `cacheMs`; a failed fetch is never cached. */
export async function fetchAcpRegistry(
  opts: AcpRegistryOptions = {},
): Promise<AcpRegistryResponse> {
  const now = opts.now ?? Date.now;
  if (opts.platform === undefined && cache && now() - cache.at < LIMITS.cacheMs) return cache.value;
  const load = async () => {
    const raw = await download(opts.fetch ?? publicFetch);
    return { agents: parseAcpRegistry(raw, opts.platform) };
  };
  if (opts.fetch) return load();
  inFlight ??= load().finally(() => {
    inFlight = undefined;
  });
  const value = await inFlight;
  cache = { at: now(), value };
  return value;
}

/** Forget the cached registry (tests). */
export function clearAcpRegistryCache(): void {
  cache = undefined;
  inFlight = undefined;
}
