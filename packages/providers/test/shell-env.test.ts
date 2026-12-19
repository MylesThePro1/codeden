import { describe, expect, it } from "vitest";
import { shellEnv } from "../src/util/shell-env";
import { DEFAULT_PATHEXT } from "../src/util/system-path";

/** The environment a shell gets (§15): one PATH, PATHEXT and a usable fallback. */

describe("shellEnv", () => {
  it("merges a Path inherited and a PATH given into one variable, the given first", () => {
    const env = shellEnv(
      { PATH: "C:\\Extra" },
      { Path: "C:\\Base;C:\\Shared", PATHEXT: ".EXE" },
      "win32",
    );
    const pathKeys = Object.keys(env).filter((name) => name.toLowerCase() === "path");
    expect(pathKeys).toEqual(["Path"]);
    expect(env.Path).toBe("C:\\Extra;C:\\Base;C:\\Shared");
    expect(env.PATHEXT).toBe(".EXE");
  });

  it("keeps the inherited PATH when nothing overrides it and drops duplicates", () => {
    const env = shellEnv({}, { Path: "C:\\A;C:\\B;C:\\a" }, "win32");
    expect(env.Path).toBe("C:\\A;C:\\B");
  });

  it("gives an empty PATH Windows' own folders and a missing PATHEXT its default", () => {
    const env = shellEnv({}, { SystemRoot: "C:\\Windows" }, "win32");
    expect(env.Path).toContain("C:\\Windows\\System32");
    expect(env.Path).toContain("WindowsPowerShell");
    expect(env.PATHEXT).toBe(DEFAULT_PATHEXT);

    const empty = shellEnv({}, { Path: "" }, "win32");
    expect(empty.Path).toContain("System32");
  });

  it("leaves a POSIX PATH alone, and fills one that is missing", () => {
    expect(shellEnv({}, { PATH: "/home/me/bin:/usr/bin" }, "linux").PATH).toBe(
      "/home/me/bin:/usr/bin",
    );
    const missing = shellEnv({}, {}, "linux");
    expect(missing.PATH).toContain("/usr/bin");
  });

  it("still drops CodeDen's own variables", () => {
    const env = shellEnv({}, { PATH: "C:\\A", CODEDEN_HOME: "C:\\home" }, "win32");
    expect(env).not.toHaveProperty("CODEDEN_HOME");
  });
});
