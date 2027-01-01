import { homedir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Usage } from "../src/process/job";
import {
  OUTSIDE_SEARCH_MS,
  outsideSearch,
  parseSearch,
  resolveSearchRoot,
  splitCommand,
} from "../src/process/runaways";

const MINUTE = 60_000;
const NOW = 120 * MINUTE;
const usage = (name: string, ageMs: number): Usage => ({
  name,
  startedAt: NOW - ageMs,
  cpuMs: 0,
});
const WS = resolve("/work/app");

describe("splitCommand", () => {
  it("groups quoted words and keeps Windows backslashes", () => {
    expect(splitCommand('find "C:\\Users\\me" -name "*.log"')).toEqual([
      "find",
      "C:\\Users\\me",
      "-name",
      "*.log",
    ]);
  });

  it("splits plain words and respects single quotes", () => {
    expect(splitCommand("grep -r 'two words' src")).toEqual(["grep", "-r", "two words", "src"]);
  });
});

describe("parseSearch", () => {
  it("reads find roots before its expression and defaults to the current folder", () => {
    expect(parseSearch('find / -name "*.log"')).toEqual({ program: "find", roots: ["/"] });
    expect(parseSearch("find . -type f -name x -exec grep y {} ;")).toEqual({
      program: "find",
      roots: ["."],
    });
    expect(parseSearch("find -name x")).toEqual({ program: "find", roots: [] });
  });

  it("skips grep's pattern and options to find its roots", () => {
    expect(parseSearch("grep -r foo /etc")).toEqual({ program: "grep", roots: ["/etc"] });
    expect(parseSearch("grep -rn -e foo src tests")).toEqual({
      program: "grep",
      roots: ["src", "tests"],
    });
    expect(parseSearch("egrep -A 2 foo ~")).toEqual({ program: "egrep", roots: ["~"] });
    expect(parseSearch("fgrep --exclude=*.log -f patterns.txt src")).toEqual({
      program: "fgrep",
      roots: ["src"],
    });
  });

  it("reads rg, fd, ls, du and tree roots", () => {
    expect(parseSearch('rg -g "*.ts" foo ~')).toEqual({ program: "rg", roots: ["~"] });
    expect(parseSearch("rg --max-depth 2 foo C:/")).toEqual({ program: "rg", roots: ["C:/"] });
    expect(parseSearch("rg --files src")).toEqual({ program: "rg", roots: ["src"] });
    expect(parseSearch("fd -t f pattern /")).toEqual({ program: "fd", roots: ["/"] });
    expect(parseSearch("ls -la /")).toEqual({ program: "ls", roots: ["/"] });
    expect(parseSearch("du -sh ~")).toEqual({ program: "du", roots: ["~"] });
    expect(parseSearch("tree -L 2 C:/")).toEqual({ program: "tree", roots: ["C:/"] });
  });

  it("unwraps shell wrappers and ignores other commands", () => {
    expect(parseSearch('bash -c "find / -name x"')).toEqual({ program: "find", roots: ["/"] });
    expect(parseSearch('cmd /c "grep -r foo C:/"')).toEqual({ program: "grep", roots: ["C:/"] });
    expect(parseSearch('pwsh -NoProfile -Command "rg foo D:/"')).toEqual({
      program: "rg",
      roots: ["D:/"],
    });
    expect(parseSearch("npm test")).toBeNull();
    expect(parseSearch("node -e 'find /'")).toBeNull();
    expect(parseSearch("")).toBeNull();
  });
});

describe("resolveSearchRoot", () => {
  it("resolves relative roots against the process folder and ~ to the home folder", () => {
    expect(resolveSearchRoot("src", WS)).toBe(resolve(WS, "src"));
    expect(resolveSearchRoot("..", WS)).toBe(resolve(WS, ".."));
    expect(resolveSearchRoot("~", WS)).toBe(resolve(homedir()));
    expect(resolveSearchRoot("~/docs", WS)).toBe(resolve(homedir(), "docs"));
  });

  it.runIf(process.platform === "win32")("reads a Git Bash drive path as a Windows drive", () => {
    expect(resolveSearchRoot("/c/Users/me", WS)).toBe(resolve("C:/Users/me"));
  });
});

describe("outsideSearch", () => {
  it("flags a search that has run past the limit with a root outside the workspace", () => {
    const found = outsideSearch(
      usage("find", OUTSIDE_SEARCH_MS + MINUTE),
      'find / -name "*.log"',
      WS,
      WS,
      NOW,
    );
    expect(found).toEqual({ root: resolve("/"), minutes: 3 });
  });

  it("keeps searches inside the workspace, including the default folder", () => {
    const old = OUTSIDE_SEARCH_MS + 10 * MINUTE;
    expect(outsideSearch(usage("find", old), "find ./src -name x", WS, WS, NOW)).toBeNull();
    expect(outsideSearch(usage("find", old), "find src -name x", WS, WS, NOW)).toBeNull();
    expect(outsideSearch(usage("grep", old), "grep -r foo", WS, WS, NOW)).toBeNull();
    expect(outsideSearch(usage("rg", old), "rg foo .", WS, WS, NOW)).toBeNull();
  });

  it("flags relative roots that lead out of the workspace and the home folder", () => {
    const old = OUTSIDE_SEARCH_MS + 10 * MINUTE;
    expect(outsideSearch(usage("find", old), "find ../other -name x", WS, WS, NOW)).toEqual({
      root: resolve(WS, "../other"),
      minutes: 12,
    });
    expect(outsideSearch(usage("du", old), "du -sh ~", WS, WS, NOW)).toEqual({
      root: resolve(homedir()),
      minutes: 12,
    });
  });

  it("resolves a relative root against the process's own folder when known", () => {
    const old = OUTSIDE_SEARCH_MS + 10 * MINUTE;
    const other = resolve(WS, "../elsewhere");
    expect(outsideSearch(usage("find", old), "find . -name x", other, WS, NOW)).toEqual({
      root: other,
      minutes: 12,
    });
  });

  it("flags a wrapped search and not a plain command", () => {
    const old = OUTSIDE_SEARCH_MS + 10 * MINUTE;
    expect(
      outsideSearch(usage("bash", old), 'bash -c "find / -name x"', WS, WS, NOW),
    ).not.toBeNull();
    expect(outsideSearch(usage("node", old), "node script.js", WS, WS, NOW)).toBeNull();
  });

  it("waits until the search has run past the limit and needs a command line", () => {
    expect(outsideSearch(usage("find", OUTSIDE_SEARCH_MS), "find /", WS, WS, NOW)).toBeNull();
    expect(
      outsideSearch(usage("find", OUTSIDE_SEARCH_MS + 1), "find /", WS, WS, NOW),
    ).not.toBeNull();
    expect(outsideSearch(usage("find", OUTSIDE_SEARCH_MS + MINUTE), null, WS, WS, NOW)).toBeNull();
  });
});
