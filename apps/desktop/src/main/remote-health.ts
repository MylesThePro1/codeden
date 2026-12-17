import { HealthResponse } from "@codeden/contracts";

/** What one `/api/health` check found. */
export interface ServerHealth {
  reachable: boolean;
  /** The server's version, when it answered as CodeDen. */
  version: string | null;
  /** Why it is not reachable, in plain words; null when it is. */
  problem: string | null;
}

/** How long a health check may take before the address counts as unreachable. */
export const HEALTH_TIMEOUT_MS = 3000;

/**
 * `GET /api/health` on another CodeDen server (§17): public on the server, so no token or
 * cookie is sent, and no redirect is followed (a redirect is a wrong address, not a server).
 * Anything but a CodeDen health answer counts as unreachable, with the reason.
 */
export async function checkServerHealth(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ServerHealth> {
  let url: URL;
  try {
    url = new URL("/api/health", baseUrl);
  } catch {
    return { reachable: false, version: null, problem: "That is not a valid address." };
  }
  try {
    const res = await fetchImpl(url, {
      redirect: "manual",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        reachable: false,
        version: null,
        problem: "That address redirects; enter the address it leads to.",
      };
    }
    if (!res.ok) return { reachable: false, version: null, problem: `It answered ${res.status}.` };
    const body: unknown = await res.json().catch(() => null);
    const parsed = HealthResponse.safeParse(body);
    if (!parsed.success) {
      return {
        reachable: false,
        version: null,
        problem: "That address answered, but not as a CodeDen server.",
      };
    }
    return { reachable: true, version: parsed.data.version, problem: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      reachable: false,
      version: null,
      problem: `Could not reach it: ${message.slice(0, 300)}`,
    };
  }
}
