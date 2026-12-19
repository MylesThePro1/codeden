import type { GitLabRepo } from "@codeden/contracts";

/** Host names configured as GitLab besides the ones that name gitlab: `CODEDEN_GITLAB_HOSTS`. */
export function gitlabHostsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.CODEDEN_GITLAB_HOSTS ?? "")
    .split(",")
    .map((host) => normalizeHost(host))
    .filter(Boolean);
}

/** Lower case, without a port or surrounding spaces. glab's `--hostname` takes no port. */
export function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\w+:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
}

/**
 * Whether a remote's host is GitLab: gitlab.com, a host whose name says gitlab
 * (`gitlab.example.com`), or a host the user configured (`CODEDEN_GITLAB_HOSTS`, or the hosts
 * glab is signed in to). Self-hosted instances can have any name, so the configured list is
 * what makes `git.example.com` GitLab.
 */
export function isGitLabHost(host: string, knownHosts: readonly string[] = []): boolean {
  const name = normalizeHost(host);
  if (!name) return false;
  if (name === "gitlab.com" || name.includes("gitlab")) return true;
  return knownHosts.some((known) => normalizeHost(known) === name);
}

/** A path with `.git`, leading and trailing slashes removed; null when it isn't a project path. */
function cleanPath(raw: string): string | null {
  const path = raw
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  // A GitLab project lives under a namespace: `group/repo`, or deeper with subgroups.
  return path.includes("/") ? path : null;
}

/**
 * `{ host, path }` from a GitLab remote URL (https, ssh, git or scp-style), nested subgroups
 * included; null for anything that is not a GitLab remote. Credentials in the URL are ignored
 * (and never returned).
 */
export function parseGitLabRemote(
  url: string,
  knownHosts: readonly string[] = [],
): { host: string; path: string } | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  let host: string | null = null;
  let rawPath: string | null = null;
  const scp = /^(?:[^@/\s]+@)([^:/\s]+):(.+)$/.exec(trimmed);
  if (scp?.[1] && scp[2]) {
    host = scp[1];
    rawPath = scp[2];
  } else {
    try {
      const parsed = new URL(trimmed);
      if (["http:", "https:", "ssh:", "git:"].includes(parsed.protocol)) {
        host = parsed.hostname;
        rawPath = parsed.pathname;
      }
    } catch {
      return null;
    }
  }
  if (!host || !rawPath || !isGitLabHost(host, knownHosts)) return null;
  const path = cleanPath(rawPath);
  return path ? { host: normalizeHost(host), path } : null;
}

/**
 * GitLab coordinates from a remote URL, with the default branch code detection found; null
 * when the remote is not on GitLab.
 */
export function gitLabRepoFromRemote(
  remoteUrl: string,
  defaultBranch: string | null,
  knownHosts: readonly string[] = [],
): GitLabRepo | null {
  const parsed = parseGitLabRemote(remoteUrl, knownHosts);
  if (!parsed) return null;
  return { ...parsed, remoteUrl, defaultBranch: defaultBranch ?? "main" };
}
