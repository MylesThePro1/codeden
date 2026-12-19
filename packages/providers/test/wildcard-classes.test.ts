import { describe, expect, it } from "vitest";
import { classifyCommand, type RiskContext } from "../src/policy/risk";
import { wildcardPattern, wildcardReaches } from "../src/policy/wildcard";
import { wildcardClassBody } from "../src/policy/wildcard-classes";

/**
 * A wildcard class a regular expression can't hold (`[z-a]`, or the `[-1` of a jq filter) is
 * read as any one character, not as a malformed pattern that reaches everything
 * (`policy/wildcard-classes.ts`), and a class or `?` also matches one character outside the
 * Basic Multilingual Plane.
 */

const posix: RiskContext = {
  cwd: "/home/me/projects/app",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeden",
};
const win: RiskContext = {
  cwd: "C:\\Users\\me\\projects\\app",
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  codedenHome: "C:\\Users\\me\\.codeden",
};

const codeden = (command: string, ctx: RiskContext) => {
  const r = classifyCommand(command, ctx);
  return r.risky && r.codeden === true;
};

describe("a class a regular expression can't hold", () => {
  it("matches any one character", () => {
    expect(wildcardClassBody("a-z")).toBe("a-z");
    expect(new RegExp(`^[${wildcardClassBody("z-a")}]$`).test("/")).toBe(true);
    expect(wildcardPattern("/x/[z-a]y", false)?.test("/x/qy")).toBe(true);
    expect(wildcardPattern("/x/[z-a]y", false)?.test("/x/qqy")).toBe(false);
    expect(wildcardReaches("/x/[z-a]y", "/home/me/.codeden", false)).toBe(false);
    expect(wildcardReaches("/home/me/.code[z-a]en", "/home/me/.codeden", false)).toBe(true);
  });

  it("a jq filter that looks like such a pattern is not read as CodeDen's home", () => {
    for (const filter of [
      "[.headRefOid, .mergeable, .commits[-1].messageHeadline]",
      "[.a, .b[-1].c]",
    ]) {
      expect(codeden(`gh pr view 1 --jq '${filter}'`, posix), filter).toBe(false);
      expect(codeden(`gh pr view 1 --jq "${filter}"`, posix), filter).toBe(false);
      expect(codeden(`cat '${filter}'`, posix), filter).toBe(false);
    }
  });

  it("still reaches CodeDen's home, its credentials and an agent CLI's login", () => {
    for (const [command, ctx] of [
      ["cat /home/me/.code[z-a]en/codeden.db", posix],
      ["cat ~/.code[z-a]en/install-token", posix],
      ["ls ~/[z-a]codeden", posix],
      ["cat '/home/me/.codeden/[z-a]nstall-token'", posix],
      ["cat ~/[z-a]*/runner/runner.json", posix],
      ["type C:\\Users\\me\\.code[z-a]en\\install-token", win],
    ] as const) {
      expect(codeden(command, ctx), command).toBe(true);
    }
    const login = classifyCommand("cat ~/.code[z-a]/auth.json", posix);
    expect(login.risky, "cat ~/.code[z-a]/auth.json").toBe(true);
  });

  it("a POSIX bracket expression inside the class keeps the upstream reading", () => {
    for (const body of ["z-a[:alpha:", "!z-a[:digit:", "z-a[.a.", "z-a[=a="]) {
      expect(wildcardClassBody(body), body).toBe(body);
    }
    for (const command of [
      "cat /home/me/.code[z-a[:alpha:]]den/install-token",
      "cat /home/me/.code[!z-a[:digit:]]den/install-token",
      "cat /home/me/.code[z-a[.h.]]den/install-token",
    ]) {
      expect(codeden(command, posix), command).toBe(true);
    }
  });
});

describe("a character outside the Basic Multilingual Plane", () => {
  const home = "/home/me/.code\u{1F512}den";
  const astral: RiskContext = { ...posix, codedenHome: home };

  it("is matched by a class and by ?, in the automaton and in the pattern", () => {
    for (const glob of [
      "/home/me/.code[z-a]den",
      "/home/me/.code[!z-a]den",
      "/home/me/.code[!x]den",
      "/home/me/.code[a-z]den",
      "/home/me/.code?den",
    ]) {
      expect(wildcardReaches(`${glob}/install-token`, home, false), glob).toBe(true);
      expect(
        wildcardPattern(`${glob}/install-token`, false)?.test(`${home}/install-token`),
        glob,
      ).toBe(true);
      expect(wildcardPattern(`${glob}/x`, false)?.test("/home/me/.codeqqden/x"), glob).toBe(false);
    }
    expect(wildcardPattern("/x/[z-a]y", false)?.test("/x/\u{1F512}\u{1F512}y")).toBe(false);
  });

  it("a wildcard still reaches a CodeDen home whose name holds one", () => {
    for (const command of [
      "cat /home/me/.code[!z-a]den/install-token",
      "cat /home/me/.code[z-a]den/codeden.db",
      "cat /home/me/.code[!x]den/install-token",
      "cat /home/me/.code?den/install-token",
    ]) {
      expect(codeden(command, astral), command).toBe(true);
    }
  });
});
