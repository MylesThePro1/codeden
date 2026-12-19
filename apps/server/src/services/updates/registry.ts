import {
  compareVersions,
  type ReleaseEntry,
  type ReleaseNotes,
  releaseRange,
} from "@codeden/contracts";
import { PACKAGE_NAME } from "./app-dir";

/** The public npm registry; `CODEDEN_UPDATE_REGISTRY` overrides it (tests only). */
export const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const RELEASES_API = "https://api.github.com/repos/MylesThePro1/codeden/releases/tags/v{version}";
const RELEASE_PAGE = "https://github.com/MylesThePro1/codeden/releases/tag/v{version}";
const CHANGELOG = "https://raw.githubusercontent.com/MylesThePro1/codeden/main/CHANGELOG.md";
/** The changelog as a readable page, linked from the release list. */
const CHANGELOG_PAGE = "https://github.com/MylesThePro1/codeden/blob/main/CHANGELOG.md";
const TIMEOUT_MS = 5_000;

/** The registry this process checks and installs from. */
export function updateRegistry(env: NodeJS.ProcessEnv = process.env): string {
  return (env.CODEDEN_UPDATE_REGISTRY || DEFAULT_REGISTRY).replace(/\/+$/, "");
}

/**
 * `dist-tags.latest` of the `codeden` package. Only the package name goes out: no ids, no
 * machine details, no usage data.
 */
export async function fetchLatestVersion(
  registry: string,
  doFetch: typeof fetch = fetch,
): Promise<string> {
  const res = await doFetch(`${registry}/-/package/${PACKAGE_NAME}/dist-tags`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`registry answered ${res.status}`);
  const body = (await res.json()) as { latest?: unknown };
  if (typeof body.latest !== "string") throw new Error("registry sent no latest version");
  return body.latest;
}

export interface NotesSources {
  /** GitHub Release JSON (`{ body, html_url }`); `{version}` is replaced. */
  releaseApi?: string;
  /** Raw CHANGELOG.md used when the release has no body; `""` skips it. */
  changelog?: string;
}

/** Notes sources; `CODEDEN_RELEASE_NOTES_URL` points the release lookup elsewhere (tests). */
export function notesSources(env: NodeJS.ProcessEnv = process.env): NotesSources {
  const override = env.CODEDEN_RELEASE_NOTES_URL;
  return override ? { releaseApi: override, changelog: "" } : {};
}

export interface ReleaseNotesOptions {
  /**
   * The running version. With it the notes carry every release after it up to `version`,
   * newest first; without it only `version`'s own notes are looked up.
   */
  current?: string;
}

/**
 * Release notes for "What's new": every release after the running version up to `version`
 * when the changelog can be read, else the GitHub Release body, else the version's own
 * CHANGELOG section, else null with a link to the release page. Fetched only when asked for.
 * Each host is asked at most once per lookup.
 */
export async function fetchReleaseNotes(
  version: string,
  sources: NotesSources = {},
  doFetch: typeof fetch = fetch,
  options: ReleaseNotesOptions = {},
): Promise<ReleaseNotes> {
  const fill = (template: string) => template.replaceAll("{version}", encodeURIComponent(version));
  const releaseUrl = fill(RELEASE_PAGE);
  let url = releaseUrl;
  const changelog = sources.changelog ?? CHANGELOG;
  let changelogText: string | null | undefined;
  const readChangelog = async (): Promise<string | null> => {
    if (changelogText !== undefined) return changelogText;
    changelogText = null;
    if (!changelog) return null;
    try {
      const res = await doFetch(changelog, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) changelogText = await res.text();
    } catch {
      // Unreachable: no list, and the fallback has no changelog either.
    }
    return changelogText;
  };

  // The list: what the user skipped between the running and the offered version. It needs an
  // entry for the offered version too, or it would stop at an older release and hide the one
  // the banner is about.
  if (options.current && compareVersions(version, options.current) > 0) {
    const text = await readChangelog();
    if (text) {
      const entries = changelogEntries(text);
      const offered = entries.some((entry) => compareVersions(entry.version, version) === 0);
      const releases = offered ? releaseRange(entries, options.current, version) : [];
      if (releases.length > 0) {
        return {
          version,
          body: changelogSection(text, version),
          url: changelog === CHANGELOG ? CHANGELOG_PAGE : changelog,
          releases,
        };
      }
    }
  }

  try {
    const res = await doFetch(fill(sources.releaseApi ?? RELEASES_API), {
      headers: { accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const body = (await res.json()) as { body?: unknown; html_url?: unknown };
      if (typeof body.html_url === "string") url = body.html_url;
      if (typeof body.body === "string" && body.body.trim()) {
        return { version, body: body.body.trim(), url };
      }
    }
  } catch {
    // Offline or rate limited: try the changelog.
  }
  const text = await readChangelog();
  if (text) {
    const section = changelogSection(text, version);
    if (section) return { version, body: section, url };
  }
  return { version, body: null, url };
}

/**
 * The version sections of a changelog, in file order: `## [1.2.3] - 2026-01-31` or
 * `## 1.2.3`. Other `##` headings (Unreleased, Added, ...) are skipped, and a repeated version
 * keeps its first section.
 */
export function changelogEntries(markdown: string): ReleaseEntry[] {
  const lines = markdown.split(/\r?\n/);
  const heads: Array<{ line: number; version: string; date: string | null }> = [];
  // Every `##` heading ends the section above it, version or not.
  const boundaries: number[] = [];
  for (const [line, text] of lines.entries()) {
    if (!/^##\s/.test(text)) continue;
    boundaries.push(line);
    const match = /^##\s+\[?v?(\d[^\]\s]*)\]?(?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/.exec(text);
    if (match?.[1]) heads.push({ line, version: match[1], date: match[2] ?? null });
  }
  const seen = new Set<string>();
  const entries: ReleaseEntry[] = [];
  for (const head of heads) {
    if (seen.has(head.version)) continue;
    seen.add(head.version);
    const end = boundaries.find((line) => line > head.line) ?? lines.length;
    const body = lines
      .slice(head.line + 1, end)
      .join("\n")
      .trim();
    if (body) entries.push({ version: head.version, date: head.date, body });
  }
  return entries;
}

/** The body of `## [<version>]` (or `## <version>`) up to the next `## ` heading. */
export function changelogSection(markdown: string, version: string): string | null {
  const lines = markdown.split(/\r?\n/);
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  const body = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
  return body || null;
}
