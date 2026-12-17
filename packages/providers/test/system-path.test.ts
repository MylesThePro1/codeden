import { describe, expect, it } from "vitest";
import {
  DEFAULT_PATHEXT,
  expandWindowsVars,
  mergePathValues,
  refreshProcessPath,
  splitPathValue,
} from "../src/util/system-path";

/** PATH handling for shells (§14): merging, deduplicating and expanding the registry's. */

describe("mergePathValues", () => {
  it("keeps order and drops duplicates and empty entries on Windows", () => {
    expect(mergePathValues(["C:\\A;;C:\\B", "c:\\a;C:\\C", undefined], "win32")).toBe(
      "C:\\A;C:\\B;C:\\C",
    );
  });

  it("keeps entries that differ only in case on POSIX", () => {
    expect(mergePathValues(["/bin:/usr/bin", "/Bin:/opt"], "linux")).toBe(
      "/bin:/usr/bin:/Bin:/opt",
    );
  });

  it("unwraps quoted entries and keeps a long list whole", () => {
    expect(mergePathValues(['"C:\\A B";C:\\C'], "win32")).toBe("C:\\A B;C:\\C");
    const dirs = Array.from({ length: 500 }, (_, i) => `C:\\tools\\${i}`);
    const long = dirs.join(";");
    expect(mergePathValues([long], "win32")).toBe(long);
  });
});

describe("splitPathValue", () => {
  it("splits on the platform's separator", () => {
    expect(splitPathValue("C:\\A;C:\\B", "win32")).toEqual(["C:\\A", "C:\\B"]);
    expect(splitPathValue("/bin:/usr/bin", "linux")).toEqual(["/bin", "/usr/bin"]);
  });
});

describe("refreshProcessPath", () => {
  const registry =
    (values: { machine?: string | null; user?: string | null }) =>
    async (scope: "machine" | "user") =>
      values[scope] ?? null;

  it("merges the registry's Path without copying this process's PATH into itself", async () => {
    const env: NodeJS.ProcessEnv = { Path: "C:\\A;C:\\X", SystemRoot: "C:\\Windows" };
    const readRegistry = registry({ machine: "C:\\A;%PATH%;C:\\B", user: "%PATH%;C:\\C" });
    expect(await refreshProcessPath({ platform: "win32", env, readRegistry })).toEqual([
      "C:\\B",
      "C:\\C",
    ]);
    expect(env.Path).toBe("C:\\A;C:\\X;C:\\B;C:\\C");
    // Another refresh adds nothing: the registry's %PATH% was never expanded to the merged PATH.
    expect(await refreshProcessPath({ platform: "win32", env, readRegistry })).toEqual([]);
    expect(env.Path).toBe("C:\\A;C:\\X;C:\\B;C:\\C");
  });

  it("fills a missing PATH from the registry and restores PATHEXT", async () => {
    const env: NodeJS.ProcessEnv = {};
    await refreshProcessPath({
      platform: "win32",
      env,
      readRegistry: registry({ machine: "C:\\Windows\\System32" }),
    });
    expect(env.PATH).toBe("C:\\Windows\\System32");
    expect(env.PATHEXT).toBe(DEFAULT_PATHEXT);
  });

  it("keeps the name PATH already has (Path) instead of adding a second one", async () => {
    const env: NodeJS.ProcessEnv = { Path: "C:\\A", PATHEXT: ".EXE" };
    await refreshProcessPath({
      platform: "win32",
      env,
      readRegistry: registry({ user: "C:\\B" }),
    });
    expect(Object.keys(env).filter((name) => name.toLowerCase() === "path")).toEqual(["Path"]);
    expect(env.Path).toBe("C:\\A;C:\\B");
    expect(env.PATHEXT).toBe(".EXE");
  });

  it("leaves PATH alone off Windows", async () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    expect(
      await refreshProcessPath({
        platform: "darwin",
        env,
        readRegistry: registry({ machine: "/opt/homebrew/bin" }),
      }),
    ).toEqual([]);
    expect(env).toEqual({ PATH: "/usr/bin" });
  });
});

describe("expandWindowsVars", () => {
  it("expands names without case and keeps unknown ones", () => {
    expect(expandWindowsVars("%SystemRoot%\\bin;%NOPE%", { SYSTEMROOT: "C:\\Windows" })).toBe(
      "C:\\Windows\\bin;%NOPE%",
    );
  });
});
