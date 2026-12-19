import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectAntigravity } from "../src/antigravity/detect";
import { detectOpenCode } from "../src/opencode/detect";
import { clearExecutableCache, findExecutable } from "../src/util/locate";

// #123: a copy found on disk whose `--version` check could not finish (it timed out while
// the tool was wedged or the machine was busy) is present but unverified, not absent and
// not proven broken. Detection must say so with the real failure, never "not installed".
describe("a copy that cannot be verified is not 'not installed' (#123)", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    clearExecutableCache();
    dir = mkdtempSync(join(tmpdir(), "codeden-locate-"));
    file = join(dir, process.platform === "win32" ? "opencode.exe" : "opencode");
    writeFileSync(file, "not empty");
    if (process.platform !== "win32") chmodSync(file, 0o755);
  });

  afterEach(() => {
    clearExecutableCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports a timed-out copy as unverified, not broken", async () => {
    const lookup = await findExecutable("opencode", {
      platform: process.platform,
      pathEnv: "",
      knownLocations: [file],
      validate: async () => ({
        ok: false,
        reason: "did not answer `--version` within 8s",
        retry: true,
      }),
    });
    expect(lookup.command).toBeUndefined();
    expect(lookup.broken).toEqual([]);
    expect(lookup.unverified).toEqual([
      { path: file, reason: "did not answer `--version` within 8s" },
    ]);
  });

  it("still reports a copy that runs and fails as broken", async () => {
    const lookup = await findExecutable("opencode", {
      platform: process.platform,
      pathEnv: "",
      knownLocations: [file],
      validate: async () => ({ ok: false, reason: "exited with code 1 on `--version`" }),
    });
    expect(lookup.command).toBeUndefined();
    expect(lookup.unverified).toBeUndefined();
    expect(lookup.broken).toEqual([{ path: file, reason: "exited with code 1 on `--version`" }]);
  });

  it("(b) OpenCode found but unverified: installed, detection failed, real reason", async () => {
    const status = await detectOpenCode({
      lookup: {
        version: null,
        broken: [],
        unverified: [{ path: "/bin/opencode", reason: "did not answer `--version` within 15s" }],
      },
      probe: async () => {
        throw new Error("probe must not run for an unverified copy");
      },
    });
    expect(status.installed).toBe(true);
    expect(status.executablePath).toBe("/bin/opencode");
    expect(status.loggedIn).toBeNull();
    expect(status.issues).toHaveLength(1);
    expect(status.issues[0]).toMatchObject({ code: "detect_failed" });
    expect(status.issues[0]?.message).toContain("did not answer `--version` within 15s");
    expect(status.issues[0]?.message).not.toContain("not installed");
  });

  it("(a) OpenCode nowhere: accurate not-installed", async () => {
    const status = await detectOpenCode({ lookup: { version: null, broken: [] } });
    expect(status.installed).toBe(false);
    expect(status.issues[0]).toMatchObject({ code: "not_installed" });
    expect(status.issues[0]?.message).toContain("OpenCode is not installed");
  });

  it("(b) Antigravity found but unverified: detection failed, not 'too old'", async () => {
    const status = await detectAntigravity({
      lookup: {
        version: null,
        broken: [],
        unverified: [{ path: "/bin/agy", reason: "did not answer `--version` within 15s" }],
      },
    });
    expect(status.installed).toBe(true);
    expect(status.issues).toHaveLength(1);
    expect(status.issues[0]).toMatchObject({ code: "detect_failed" });
    expect(status.issues[0]?.message).not.toContain("too old");
  });
});
