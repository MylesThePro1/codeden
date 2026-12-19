import type { GitLabAuthHost, GitLabConnection } from "@codeden/contracts";
import { ServiceError } from "../errors";
import type { Exec, ExecResult } from "../exec";

/** The GitLab CLI is not installed; nothing can reach GitLab until it is. */
export class GlabNotInstalledError extends ServiceError {
  constructor() {
    super(
      409,
      "glab_not_installed",
      "The GitLab CLI (glab) is not installed. Install it from https://gitlab.com/gitlab-org/cli and run `glab auth login`.",
    );
    this.name = "GlabNotInstalledError";
  }
}

/** `glab` is installed but has no usable login, or GitLab rejected it. */
export class GitLabNotConnectedError extends ServiceError {
  constructor(message = "GitLab is not connected. Run `glab auth login`.") {
    super(409, "gitlab_not_connected", message);
    this.name = "GitLabNotConnectedError";
  }
}

export interface GlabDeps {
  exec: Exec;
}

/**
 * The hosts `glab` is signed in to, read from `glab auth status`. Never from its token: glab
 * owns GitLab authentication (its config or keyring), and CodeDen only asks whether a login
 * exists. `--show-token` is never passed.
 */
export async function glabAuthHosts(exec: Exec): Promise<GitLabConnection> {
  const json = await exec("glab", ["auth", "status", "--all", "--output", "json"], {
    timeoutMs: 15_000,
    maxOutput: 64 * 1024,
  });
  if (json.notFound) throw new GlabNotInstalledError();
  if (json.code === 0) {
    const hosts = parseGlabAuthJson(json.stdout);
    if (hosts) return connectionOf(hosts);
  }
  // Older glab has no JSON output: its text has the same answer, without the token.
  const text = await exec("glab", ["auth", "status", "--all"], {
    timeoutMs: 15_000,
    maxOutput: 64 * 1024,
  });
  if (text.notFound) throw new GlabNotInstalledError();
  return connectionOf(parseGlabAuthText(`${text.stdout}\n${text.stderr}`));
}

function connectionOf(hosts: GitLabAuthHost[]): GitLabConnection {
  const connected = hosts.length > 0;
  return {
    connected,
    hosts,
    message: connected ? null : "GitLab is not connected. Run `glab auth login`.",
  };
}

interface AuthJsonHost {
  host?: unknown;
  hostname?: unknown;
  login?: unknown;
  user?: unknown;
  username?: unknown;
  authenticated?: unknown;
  state?: unknown;
}

function hostEntry(host: string, value: AuthJsonHost | null | undefined): GitLabAuthHost | null {
  const name = host.trim().toLowerCase();
  if (!name) return null;
  const state = typeof value?.state === "string" ? value.state.toLowerCase() : null;
  if (state && ["unauthenticated", "not_logged_in", "failed", "logged_out"].includes(state)) {
    return null;
  }
  if (value?.authenticated === false) return null;
  const login =
    [value?.login, value?.user, value?.username].find(
      (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
    ) ?? null;
  return { host: name, login };
}

/**
 * `glab auth status --all --output json` (glab 1.122+). Tolerates the report's versions: `hosts`
 * as an array of entries or an object keyed by host. Null when the output is not that report.
 */
export function parseGlabAuthJson(stdout: string): GitLabAuthHost[] | null {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const hosts = (value as { hosts?: unknown }).hosts;
  if (hosts === undefined) return null;
  const out: GitLabAuthHost[] = [];
  if (Array.isArray(hosts)) {
    for (const raw of hosts) {
      if (!raw || typeof raw !== "object") continue;
      const entry = raw as AuthJsonHost;
      const host = [entry.host, entry.hostname].find(
        (candidate): candidate is string => typeof candidate === "string",
      );
      if (!host) continue;
      const parsed = hostEntry(host, entry);
      if (parsed) out.push(parsed);
    }
  } else if (hosts && typeof hosts === "object") {
    for (const [host, entry] of Object.entries(hosts as Record<string, AuthJsonHost>)) {
      const parsed = hostEntry(host, entry);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

/**
 * The text `glab auth status` prints: a host line, then indented lines such as
 * `✓ Logged in to gitlab.com as user (keyring)` or `x Failed to log in to ...`.
 */
export function parseGlabAuthText(output: string): GitLabAuthHost[] {
  const hosts = new Map<string, string | null>();
  let current: string | null = null;
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const loggedIn = /Logged in to (\S+) as (\S+)/i.exec(trimmed);
    if (loggedIn?.[1]) {
      const host = loggedIn[1].toLowerCase();
      hosts.set(host, loggedIn[2] ?? null);
      current = host;
      continue;
    }
    const failed = /Failed to log in to (\S+)/i.exec(trimmed);
    if (failed?.[1]) {
      hosts.delete(failed[1].toLowerCase());
      current = null;
      continue;
    }
    // An unindented line with a hostname is the section header for the lines under it.
    if (!/^\s/.test(line) && /^[\w.-]+(:\d+)?$/.test(trimmed)) {
      current = trimmed.toLowerCase();
      if (!hosts.has(current)) hosts.set(current, null);
      continue;
    }
    if (/No authentication configured|not logged in/i.test(trimmed)) current = null;
  }
  return [...hosts.entries()].map(([host, login]) => ({ host, login }));
}

/**
 * GitLab through the user's own `glab` (§9's `gh` pattern, for GitLab): every call is a
 * `glab` process, so CodeDen needs no GitLab token, stores none, and follows the user's
 * existing login and host configuration.
 */
export class Glab {
  constructor(private readonly deps: GlabDeps) {}

  /** Which hosts glab is signed in to (never its token). */
  auth(): Promise<GitLabConnection> {
    return glabAuthHosts(this.deps.exec);
  }

  /**
   * One GitLab REST v4 call, JSON-decoded: `glab api --hostname <host> <path>`. glab signs
   * it with its own credentials. `path` is what follows `/api/v4/`, e.g.
   * `projects/group%2Frepo/merge_requests?state=opened`.
   */
  async api<T>(
    host: string,
    path: string,
    opts: { method?: string; fields?: string[] } = {},
  ): Promise<T> {
    const args = ["api", "--hostname", host];
    if (opts.method && opts.method.toUpperCase() !== "GET") {
      args.push("--method", opts.method.toUpperCase());
    }
    for (const field of opts.fields ?? []) args.push("--field", field);
    args.push(path);
    const result = await this.deps.exec("glab", args, {
      timeoutMs: 60_000,
      maxOutput: 8 * 1024 * 1024,
    });
    if (result.notFound) throw new GlabNotInstalledError();
    if (result.code !== 0) throw apiError(result, host);
    try {
      return JSON.parse(result.stdout) as T;
    } catch {
      throw new ServiceError(
        502,
        "gitlab_bad_response",
        `glab returned something that is not JSON for ${path}.`,
      );
    }
  }
}

/** Map a failed `glab api` to an actionable error. Its output never carries a token. */
function apiError(result: ExecResult, host: string): ServiceError {
  const output = `${result.stderr}\n${result.stdout}`.trim();
  const message = output.length > 600 ? `${output.slice(0, 600)}…` : output;
  if (/401|unauthorized|authentication required|not logged in|glab auth login/i.test(output)) {
    return new GitLabNotConnectedError(
      `GitLab rejected the request to ${host}. Run \`glab auth login\` again.`,
    );
  }
  if (/\b404\b|not found/i.test(output)) {
    return new ServiceError(404, "gitlab_not_found", `GitLab: ${message || "not found"}`);
  }
  return new ServiceError(502, "gitlab_error", `GitLab request to ${host} failed: ${message}`);
}
