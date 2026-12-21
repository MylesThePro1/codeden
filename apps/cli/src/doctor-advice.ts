import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { powershell } from "@codeden/providers";

const run = promisify(execFile);

/** What the Windows setup advice is based on, gathered before it is written. */
export interface WindowsSetupFacts {
  platform: NodeJS.Platform;
  /** Paths the advice is about, each with its volume's filesystem (null when unknown). */
  paths: Array<{ path: string; filesystem: string | null }>;
  /** Whether Windows Search already skips them; null when that can't be read (it needs admin). */
  searchExcluded?: boolean | null;
}

/**
 * Windows setup advice for `codeden doctor` (issue #171): a Dev Drive for the workspaces and
 * project folders, and keeping them out of Windows Search indexing. Advice only: doctor changes
 * nothing. Empty off Windows.
 */
export function windowsSetupAdvice(facts: WindowsSetupFacts): string[] {
  if (facts.platform !== "win32") return [];
  const lines = ["", "Windows setup (advice only: nothing was changed)"];
  const notDev = facts.paths.filter((p) => p.filesystem?.toLowerCase() !== "refs");
  if (notDev.length > 0) {
    const where = notDev
      .map((p) => `${p.path} is on ${p.filesystem ?? "a filesystem it couldn't read"}`)
      .join(", ");
    lines.push(
      `  - Put the workspaces (${where}) and your project folders on a Dev Drive. A Dev Drive is a separate ReFS volume with Defender performance mode, so builds and installs are faster and antivirus scanning costs less CPU. Trade-off: not every backup, disk-image, encryption or sync tool supports ReFS, and the drive can't hold Windows itself. Settings > System > Storage > Advanced storage settings > Disks & volumes > Create a Dev Drive.`,
    );
  }
  if (facts.searchExcluded !== true) {
    lines.push(
      "  - Exclude the workspaces and project folders from Windows Search indexing if they aren't already: Settings > Privacy & security > Searching Windows > Excluded locations. The indexer otherwise reads every dependency and build file (364 CPU minutes in one 3-day measurement). Trade-off: Windows Search and Start menu results won't include those folders.",
    );
  }
  return lines.length > 2 ? lines : [];
}

/** The nearest existing folder at or above `path`, or null (a volume root always exists). */
function existingAncestor(path: string): string | null {
  let current = path;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return current;
}

/** Read the filesystem of each path's volume with PowerShell; unknown when it can't run. */
async function filesystems(paths: string[]): Promise<Map<string, string | null>> {
  const found = new Map<string, string | null>(paths.map((path) => [path, null]));
  if (paths.length === 0) return found;
  const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const script = [
    `$paths = @(${paths.map(quote).join(",")})`,
    "foreach ($p in $paths) {",
    "  if (Test-Path -LiteralPath $p) {",
    '    "$p`t$((Get-Volume -FilePath $p).FileSystemType)"',
    "  }",
    "}",
  ].join("\n");
  try {
    const { stdout } = await run(
      powershell(),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 10_000, windowsHide: true },
    );
    for (const line of stdout.split(/\r?\n/)) {
      const [path, filesystem] = line.split("\t");
      if (path && filesystem && found.has(path)) found.set(path, filesystem.trim() || null);
    }
  } catch {
    // No PowerShell, or the volume couldn't be read: the advice still applies, as unknown.
  }
  return found;
}

/** Gather the Windows facts for a set of folders; nothing runs off Windows. */
export async function windowsSetupFacts(
  folders: string[],
  opts: { platform?: NodeJS.Platform } = {},
): Promise<WindowsSetupFacts> {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32") return { platform, paths: [] };
  const existing = [
    ...new Set(folders.map(existingAncestor).filter((path): path is string => path !== null)),
  ];
  const volumes = await filesystems(existing);
  return {
    platform,
    paths: folders.map((path) => {
      const volume = existingAncestor(path);
      return { path, filesystem: volume ? (volumes.get(volume) ?? null) : null };
    }),
    searchExcluded: null,
  };
}
