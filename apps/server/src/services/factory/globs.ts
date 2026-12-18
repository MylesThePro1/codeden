/**
 * Small glob matcher for protected paths (§10.1): `**` matches any number of path segments,
 * `*` anything but `/`, `?` one character. Paths use forward slashes and are relative to the
 * repo root. A pattern without a slash matches the base name anywhere (`LICENSE`, `*.pem`).
 * A path is read the way the file system names it first (`pathKey`): `.`/`..` segments and a
 * trailing slash cannot spell a protected path another way. Matching ignores case: on Windows
 * and macOS `.CODEDEN/x` and `.codeden/x` are the same file once checked out, so a protected
 * path can't be reached by changing its case, and matching more only escalates to a person.
 */

import { pathKey } from "@codeden/contracts";

const cache = new Map<string, RegExp>();

function toRegExp(pattern: string): RegExp {
  const cached = cache.get(pattern);
  if (cached) return cached;
  let p = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!p.includes("/")) p = `**/${p}`;
  if (p.endsWith("/")) p = `${p}**`;
  let out = "";
  for (let i = 0; i < p.length; i++) {
    const c = p.charAt(i);
    if (c === "*" && p.charAt(i + 1) === "*") {
      // `**/` = zero or more directories; a trailing `**` = everything below.
      if (p.charAt(i + 2) === "/") {
        out += "(?:[^/]+/)*";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const re = new RegExp(`^${out}$`, "i");
  cache.set(pattern, re);
  return re;
}

/** True when `path` matches `pattern`. */
export function matchesGlob(path: string, pattern: string): boolean {
  return toRegExp(pattern).test(pathKey(path, { foldCase: true }));
}

/** The patterns `path` matches. */
export function matchingGlobs(path: string, patterns: readonly string[]): string[] {
  return patterns.filter((p) => matchesGlob(path, p));
}
