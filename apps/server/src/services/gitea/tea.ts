import type { Exec } from "../exec";
import type { GiteaCli, GiteaLogins } from "./cli";
import type { GiteaLogin } from "./remote";

/**
 * `tea` (the Gitea CLI): `tea login list -o json` lists the logins (names and URLs only), and
 * `tea login helper get` hands one login's token over git's credential protocol, the documented
 * way `tea` gives it to other programs.
 */
export function teaCli(exec: Exec): GiteaCli {
  return {
    name: "tea",
    async logins(): Promise<GiteaLogins> {
      const result = await exec("tea", ["login", "list", "--output", "json"], {
        timeoutMs: 10_000,
        maxOutput: 256 * 1024,
      });
      if (result.notFound) return { installed: false };
      if (result.code !== 0) {
        return {
          installed: true,
          logins: [],
          error: "Could not list the tea logins (`tea login list`).",
        };
      }
      return { installed: true, logins: parseTeaLogins(result.stdout) };
    },
    async token(login: GiteaLogin): Promise<string | null> {
      let url: URL;
      try {
        url = new URL(login.url);
      } catch {
        return null;
      }
      // git's credential protocol: key=value lines, ended by a blank line.
      const input = `protocol=${url.protocol.replace(/:$/, "")}\nhost=${url.host}\n\n`;
      const result = await exec("tea", ["login", "helper", "get", "--login", login.name], {
        timeoutMs: 15_000,
        maxOutput: 16 * 1024,
        input,
      });
      return result.code === 0 ? credentialPassword(result.stdout) : null;
    },
    loginCommand: (serverUrl) => `tea login add --url ${serverUrl}`,
  };
}

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** The `password=` line of a git credential answer: one word, else null. */
export function credentialPassword(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("password=")) continue;
    const value = line.slice("password=".length).trim();
    return /^\S+$/.test(value) ? value : null;
  }
  return null;
}

/**
 * `tea login list -o json`: an array of rows whose keys are the table's headers (`name`, `url`,
 * `ssh_host`, `user`, `default`; older versions keep the header's case and spacing). Rows
 * without a name or an http(s) URL are left out. Holds no token.
 */
export function parseTeaLogins(stdout: string): GiteaLogin[] {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: GiteaLogin[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const field = (name: string): string => {
      for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
        if (key.toLowerCase().replace(/[\s_-]/g, "") === name) return String(value ?? "").trim();
      }
      return "";
    };
    const name = field("name");
    const url = field("url");
    if (!name || !/^https?:\/\/[^\s]+$/i.test(url)) continue;
    out.push({
      name,
      url: trimSlash(url),
      sshHost: field("sshhost") || null,
      user: field("user") || null,
      isDefault: field("default").toLowerCase() === "true",
    });
  }
  return out;
}
