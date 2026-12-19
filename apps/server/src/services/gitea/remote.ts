/**
 * Gitea/Forgejo remotes (§9 Forges): which of the user's Gitea servers a git `origin` belongs
 * to, and the repository it names. Self-hosted servers live on any host, on a port, and under a
 * sub-path (`https://example.com/git/owner/repo.git`); ssh remotes use the login's ssh host and
 * usually no sub-path (`ssh://git@git.example.com:2222/owner/repo.git`, `git@host:owner/repo`).
 */

/** A Gitea server CodeDen may talk to, as the CLI lists it. Never carries the token. */
export interface GiteaLogin {
  name: string;
  /** Web root of the server, with any sub-path (`https://example.com/git`). */
  url: string;
  /** The ssh host when it differs from the URL's (`ssh.example.com`, `host:2222`). */
  sshHost: string | null;
  user: string | null;
  isDefault: boolean;
}

/** Public Gitea/Forgejo instances CodeDen knows without configuration. */
export const PUBLIC_GITEA_SERVERS = ["https://gitea.com", "https://codeberg.org"] as const;

/**
 * Logins for servers configured in settings (and the public instances): the URL is all we know,
 * so there is no ssh host or account until the user logs in with the Gitea CLI.
 */
export function configuredLogins(hosts: readonly string[]): GiteaLogin[] {
  const out: GiteaLogin[] = [];
  for (const raw of [...PUBLIC_GITEA_SERVERS, ...hosts]) {
    const url = normalizeServerUrl(raw);
    if (url) out.push({ name: url, url, sshHost: null, user: null, isDefault: false });
  }
  return out;
}

/** `git.example.com` → `https://git.example.com`; an http(s) URL keeps its scheme and sub-path. */
export function normalizeServerUrl(raw: string): string | null {
  const value = raw.trim().replace(/\/+$/, "");
  if (!value) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** A remote URL taken apart: host (with port, lower-cased), path segments, and its kind. */
interface ParsedRemote {
  ssh: boolean;
  hostname: string;
  port: string | null;
  segments: string[];
}

/** Take a git remote URL apart (https, ssh:// or scp-style); null for anything else. */
export function parseRemote(url: string): ParsedRemote | null {
  const value = url.trim();
  // scp-style ssh (`git@host:owner/repo.git`): no scheme, a host, a colon, then the path.
  if (!value.includes("://")) {
    const scp = /^(?:[^@/\s]+@)?([^:/\s]+):([^\s]+)$/.exec(value);
    if (!scp?.[1]) return null;
    return { ssh: true, hostname: scp[1].toLowerCase(), port: null, segments: split(scp[2]) };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (scheme !== "https" && scheme !== "http" && scheme !== "ssh") return null;
  return {
    ssh: scheme === "ssh",
    hostname: parsed.hostname.toLowerCase(),
    port: parsed.port || null,
    segments: split(decodeURIComponent(parsed.pathname)),
  };
}

/** The `owner/repo` a remote names, from its last two path segments (any host or sub-path). */
export function remoteOwnerRepo(url: string): { owner: string; repo: string } | null {
  const remote = parseRemote(url);
  return remote ? ownerRepo(remote.segments.slice(-2)) : null;
}

function split(path: string | undefined): string[] {
  return (path ?? "").split("/").filter((s) => s.length > 0);
}

/** `owner/repo` from the last two segments, with `.git` dropped; null unless exactly two. */
function ownerRepo(segments: string[]): { owner: string; repo: string } | null {
  if (segments.length !== 2) return null;
  const [owner, rawRepo] = segments as [string, string];
  const repo = rawRepo.replace(/\.git$/i, "");
  if (!owner || !repo || /[\s\\]/.test(owner + repo)) return null;
  return { owner, repo };
}

/** The server's host, port and sub-path; null when its URL isn't http(s). */
function loginServer(
  login: GiteaLogin,
): { hostname: string; port: string | null; base: string[] } | null {
  try {
    const url = new URL(login.url);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return {
      hostname: url.hostname.toLowerCase(),
      port: url.port || null,
      base: split(url.pathname),
    };
  } catch {
    return null;
  }
}

/** The login's ssh host and port (`host` or `host:port`); defaults to the URL's host. */
function sshServer(login: GiteaLogin, fallback: string): { hostname: string; port: string | null } {
  const raw = (login.sshHost ?? "").trim().replace(/^[^@]+@/, "");
  if (!raw) return { hostname: fallback, port: null };
  const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(raw);
  return { hostname: (m?.[1] ?? raw).toLowerCase(), port: m?.[2] ?? null };
}

function startsWith(segments: string[], base: string[]): boolean {
  return base.every((s, i) => segments[i]?.toLowerCase() === s.toLowerCase());
}

/** A Gitea repository on one of the user's servers. */
export interface GiteaRemote {
  owner: string;
  repo: string;
  /** The matching login's URL, without a trailing slash: where its token may be sent. */
  serverUrl: string;
  login: string;
}

/**
 * The login `remoteUrl` belongs to, and the repository it names; null when it is on none of
 * them. An https remote must be on the login's host and port, under its sub-path; an ssh remote
 * on its ssh host (or URL host), with or without the sub-path. The server is always the login's
 * own URL, never something read from the remote.
 */
export function matchGiteaRemote(remoteUrl: string, logins: GiteaLogin[]): GiteaRemote | null {
  const remote = parseRemote(remoteUrl);
  if (!remote) return null;
  for (const login of logins) {
    const server = loginServer(login);
    if (!server) continue;
    let rest: string[] | null = null;
    if (!remote.ssh) {
      const samePort = (remote.port ?? "") === (server.port ?? "");
      if (
        remote.hostname === server.hostname &&
        samePort &&
        startsWith(remote.segments, server.base)
      ) {
        rest = remote.segments.slice(server.base.length);
      }
    } else {
      const ssh = sshServer(login, server.hostname);
      const hostOk = remote.hostname === ssh.hostname || remote.hostname === server.hostname;
      const portOk = !ssh.port || !remote.port || ssh.port === remote.port;
      if (hostOk && portOk) {
        rest =
          remote.segments.length > 2 && startsWith(remote.segments, server.base)
            ? remote.segments.slice(server.base.length)
            : remote.segments;
      }
    }
    const coords = rest ? ownerRepo(rest) : null;
    if (coords) {
      return { ...coords, serverUrl: login.url.replace(/\/+$/, ""), login: login.name };
    }
  }
  return null;
}
