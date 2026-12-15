// The version this fork's desktop builds carry. package.json keeps the official base version
// (the release bump and the version-sync test rely on a plain x.y.z), and the fork suffix is
// added when packaging, so the installed app and its update metadata show e.g. 0.13.2-mine.2.

/** Suffix of a fork build: `0.13.2` becomes `0.13.2-mine.2`. Bump it for the next build. */
export const DEFAULT_BUILD_SUFFIX = "mine.2";

/** The packaged version: the base version plus a fork suffix, or the base version alone. */
export function buildVersion(base, suffix = DEFAULT_BUILD_SUFFIX) {
  const pre = String(suffix ?? "")
    .trim()
    .replace(/^-+/, "");
  return pre ? `${base}-${pre}` : base;
}
