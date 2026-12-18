import { describe, expect, it } from "vitest";
import { isPathInside, namesIgnoreCase, pathKey, samePath } from "../src/path-names";

/**
 * The shared path comparison behind the protected-path checks: every spelling of a path the
 * file system would resolve to the same file, and nothing beside it.
 */

describe("pathKey", () => {
  it("resolves separators, dot segments and trailing slashes", () => {
    for (const platform of ["linux", "darwin", "win32"]) {
      expect(pathKey("./docs/../docs/DESIGN.md/", { platform }), platform).toBe(
        namesIgnoreCase(platform) ? "docs/design.md" : "docs/DESIGN.md",
      );
      expect(pathKey("docs//a/./b/../c", { platform }), platform).toBe("docs/a/c");
      expect(pathKey("/a/../../b", { platform }), platform).toBe("/b");
      expect(pathKey("a/../../b", { platform }), platform).toBe("../b");
    }
  });

  it("folds case only where the file system does", () => {
    expect(pathKey("Docs/DESIGN.md", { platform: "linux" })).toBe("Docs/DESIGN.md");
    expect(pathKey("Docs/DESIGN.md", { platform: "darwin" })).toBe("Docs/DESIGN.md");
    expect(pathKey("Docs/DESIGN.md", { platform: "win32" })).toBe("docs/design.md");
    expect(namesIgnoreCase("win32")).toBe(true);
    expect(namesIgnoreCase("linux")).toBe(false);
  });

  it("reads a backslash as a separator only on Windows", () => {
    expect(pathKey("docs\\DESIGN.md", { platform: "win32" })).toBe("docs/design.md");
    expect(pathKey("docs\\DESIGN.md", { platform: "linux" })).toBe("docs\\DESIGN.md");
  });

  it("keeps roots and resolves a relative path against a folder", () => {
    expect(pathKey("/", { platform: "linux" })).toBe("/");
    expect(pathKey("C:\\", { platform: "win32" })).toBe("c:");
    expect(pathKey("\\\\server\\share\\x", { platform: "win32" })).toBe("//server/share/x");
    expect(pathKey("\\\\?\\C:\\repo\\x", { platform: "win32" })).toBe("c:/repo/x");
    expect(pathKey("../b", { cwd: "C:\\repo\\src", platform: "win32" })).toBe("c:/repo/b");
    expect(pathKey("../b", { cwd: "/repo/src", platform: "linux" })).toBe("/repo/b");
  });
});

describe("samePath and isPathInside", () => {
  it("matches at a part boundary, never a bare string prefix", () => {
    const posix = { platform: "linux" } as const;
    expect(isPathInside("docs/DESIGN.md", "docs", posix)).toBe(true);
    expect(isPathInside("docs/DESIGN.md", "docs/DESIGN.md", posix)).toBe(true);
    expect(isPathInside("docs/DESIGN.md.bak", "docs/DESIGN.md", posix)).toBe(false);
    expect(isPathInside("mydocs/design.md", "docs", posix)).toBe(false);
    expect(isPathInside("docs/design.mdx", "docs/DESIGN.md", posix)).toBe(false);
    expect(isPathInside("/a/b", "/", posix)).toBe(true);
  });

  it("reads every spelling of a path on Windows as one", () => {
    const win = { platform: "win32" } as const;
    for (const path of [
      "Docs/DESIGN.md",
      "docs\\design.md",
      "./docs/../docs/DESIGN.md",
      "docs/DESIGN.md/",
    ]) {
      expect(samePath(path, "docs/design.md", win), path).toBe(true);
    }
    expect(samePath("C:\\repo\\docs\\DESIGN.md", "C:/repo/docs/design.md", win)).toBe(true);
  });

  it("stays exact on POSIX, apart from dot segments and a trailing slash", () => {
    const posix = { platform: "linux" } as const;
    expect(samePath("docs/DESIGN.md/", "docs/DESIGN.md", posix)).toBe(true);
    expect(samePath("./docs/../docs/DESIGN.md", "docs/DESIGN.md", posix)).toBe(true);
    expect(samePath("Docs/DESIGN.md", "docs/DESIGN.md", posix)).toBe(false);
    expect(samePath("docs\\DESIGN.md", "docs/DESIGN.md", posix)).toBe(false);
  });
});
