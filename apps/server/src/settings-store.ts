import { existsSync } from "node:fs";
import { dirname } from "node:path";
import {
  configuredWorktreesProblem,
  Settings,
  type SettingsPatch,
  worktreeLinkMessage,
} from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "./json-file";
import { linkedComponent } from "./paths";
import { type FileReset, loadUserJsonFile } from "./user-json-file";

/** Loads and saves `<home>/settings.json` (non-secret user settings). */
export class SettingsStore {
  private current: Settings;
  /**
   * Set when the file on disk could not be used (not valid JSON, or invalid settings): it was
   * kept as `settings.json.invalid-<timestamp>` and CodeDen started from defaults.
   */
  readonly reset: FileReset | null;

  constructor(private readonly file: string) {
    const existed = existsSync(file);
    const { value, reset } = loadUserJsonFile(file, Settings);
    const previous = existed
      ? (readJsonFile(file) as {
          worktrees?: { policy?: unknown };
          providers?: { repositoryAgentConfig?: unknown };
        } | null)
      : null;
    // A file written before Antigravity started off, and before the repository-config
    // allowance existed: turn Antigravity off once. After the next save the allowance is in
    // the file, so a person who turns Antigravity back on keeps it on.
    const beforeAntigravityOff =
      previous !== null && previous.providers?.repositoryAgentConfig === undefined;
    if (beforeAntigravityOff && !value.providers.disabled.includes("antigravity")) {
      value.providers.disabled.push("antigravity");
    }
    if (previous?.worktrees && previous.worktrees.policy !== 2) {
      value.worktrees.cleanup = true;
      value.worktrees.afterDays = 1;
      writeJsonFile(file, value);
    } else if (!existed || beforeAntigravityOff) writeJsonFile(file, value);
    this.current = value;
    this.reset = reset;
  }

  /** The settings in `file`, or defaults when it is missing or broken. Never writes anything. */
  static read(file: string): Settings {
    const parsed = Settings.safeParse(readJsonFile(file) ?? {});
    return parsed.success ? parsed.data : Settings.parse({});
  }

  get(): Settings {
    return this.current;
  }

  /** Deep-merge a patch, validate, persist and return the new settings. Throws on invalid input. */
  update(patch: SettingsPatch): Settings {
    const merged = deepMerge(this.current, patch);
    const next = Settings.parse(merged);
    // A new workspaces folder (#172) must be a real folder outside the home,
    // never reached through a link: git would resolve the link to another
    // drive while CodeDen stores the linked path.
    const directory = next.worktrees.directory;
    if (directory && directory !== this.current.worktrees.directory) {
      const home = dirname(this.file);
      const problem = configuredWorktreesProblem(directory, home);
      if (problem) throw new Error(problem);
      const linked = linkedComponent(directory, home);
      if (linked) throw new Error(worktreeLinkMessage(linked));
    }
    writeJsonFile(this.file, next);
    this.current = next;
    return next;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recursively merge `patch` into `base`. Arrays and primitives replace; `undefined` is skipped;
 * `null` over an object or a missing key removes the key (so record entries such as per-project overrides can
 * be deleted, and schema defaults refill anything required).
 */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch))
    return (patch === undefined ? base : patch) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null && (isPlainObject(out[key]) || out[key] === undefined)) {
      delete out[key];
      continue;
    }
    out[key] = deepMerge(out[key], value);
  }
  return out as T;
}
