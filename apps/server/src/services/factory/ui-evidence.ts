/** Image extensions that count as screenshot evidence when committed and referenced in the PR. */
const SCREENSHOT_EXT = new Set([".avif", ".gif", ".jpeg", ".jpg", ".png", ".svg", ".webp"]);

function imagePath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  return dot >= 0 && SCREENSHOT_EXT.has(path.slice(dot).toLowerCase());
}

/**
 * Committed image files referenced from the PR body. A structural fallback for builders that
 * cannot attach screenshots with `attach_evidence`: the screenshot was committed to the PR
 * branch and named in the PR body.
 */
export function referencedScreenshots(body: string, files: string[]): string[] {
  if (!body) return [];
  const lower = body.toLowerCase();
  return files.filter((p) => {
    if (!imagePath(p)) return false;
    const name = p.toLowerCase();
    return lower.includes(name) || lower.includes(p.replaceAll("\\", "/").toLowerCase());
  });
}
