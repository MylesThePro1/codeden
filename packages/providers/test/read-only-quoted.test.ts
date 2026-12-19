import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import { readOnlyCommandDenial } from "../src/policy/read-only";
import { cmdQuotes, posixQuotes, powershellQuotes } from "../src/policy/read-only-quotes";
import type { RiskContext } from "../src/policy/risk";

/**
 * The read-only allowlist leaves an operator inside quotes alone only where every shell that
 * may run the command reads the quotes the same, and refuses a command whose quotes a shell
 * that may run it reads differently (`policy/read-only-quotes.ts`).
 */

const ctx: RiskContext = {
  cwd: "/home/me/projects/app",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeden",
};

const MODES = ["posix", "powershell", "any"] as const;
const pmDenial = (command: string, tool = "Bash") =>
  new ClaudePolicy("auto", ctx, true).denial(tool, { command });

/**
 * Read commands, and how each mode judges them: A allowed, R refused. Modes: bash/zsh (Claude's
 * Bash tool), PowerShell (its PowerShell tool), any (ACP, OpenCode). Where PowerShell or cmd may
 * run the command, a quoted `& | < > ^ % !` is refused.
 */
const READS: [string, string, string, string][] = [
  [
    String.raw`gh api repos/o/r/compare/A...B --jq "[.files[] | select(.status == \"removed\")] | length"`,
    "A",
    "R",
    "R",
  ],
  [
    `gh api repos/o/r/compare/A...B --jq '[.files[] | select(.status == "removed")] | length'`,
    "A",
    "R",
    "R",
  ],
  [
    `gh pr list --repo o/r --state open --json number,headRefOid,mergeable,labels --jq ".[] | [.number, .headRefOid, .mergeable, .labels[].name] | @tsv"`,
    "A",
    "R",
    "R",
  ],
  [
    `gh pr view 134 --repo o/r --json headRefOid,mergeable,commits --jq "[.headRefOid, .mergeable, .commits[-1].messageHeadline]"`,
    "A",
    "A",
    "A",
  ],
  [
    String.raw`gh api repos/o/r/pulls/5/comments --jq "map(select(.commit_id == \"abc123\"))"`,
    "A",
    "R",
    "R",
  ],
  [`gh api repos/o/r/pulls/5/comments --jq '.[] | .user.login'`, "A", "R", "R"],
  [`gh api repos/o/r/pulls/5/comments --jq ".[] | .user.login"`, "A", "R", "R"],
  [`gh api repos/o/r/pulls/5/comments --jq "map(.user.login)"`, "A", "A", "A"],
  [
    String.raw`gh run list --json databaseId,status --jq ".[] | select(.status == \"completed\") | .databaseId"`,
    "A",
    "R",
    "R",
  ],
  [
    `gh pr checks 5 --json name,state --jq '.[] | select(.state != "SUCCESS") | .name'`,
    "A",
    "R",
    "R",
  ],
  [
    `gh pr list --json number,title --template '{{range .}}{{.number}}|{{.title}}{{end}}'`,
    "A",
    "R",
    "R",
  ],
  [`gh pr list --json title --template "{{range .}}{{.title}} {{end}}"`, "A", "A", "A"],
  [`jq '.[] | select(.a == "b")' data.json`, "A", "R", "R"],
  [`jq -r '.[] | [.a, .b] | @tsv' data.json`, "A", "R", "R"],
  [`jq -s 'map(.x) | add' data.json`, "A", "R", "R"],
  [`jq ".[-1]" data.json`, "A", "A", "A"],
  [`jq "{a: .b, c: [.d[0]]}" data.json`, "A", "A", "A"],
  [`grep -E 'foo|bar' src/a.ts`, "A", "R", "R"],
  [`grep -e "foo|bar" -r src`, "A", "R", "R"],
  [`rg "foo|bar" src`, "A", "R", "R"],
  [`rg "a; b" src`, "A", "A", "A"],
  [`rg "foo(bar)" src`, "A", "A", "A"],
  [`git log --format="%h|%an|%s" -n 5`, "A", "R", "R"],
  [`git log --grep="feat|fix" -E --oneline`, "A", "R", "R"],
  [`git log --grep="fix(ci)" --oneline`, "A", "A", "A"],
  // Windows paths: a `\` inside a word, or before a quote inside quotes, is no escape anywhere.
  [String.raw`cat C:\x\y.txt`, "A", "A", "A"],
  [String.raw`rg foo C:\src\app`, "A", "A", "A"],
  [String.raw`rg foo "C:\Program Files\app"`, "A", "A", "A"],
  [String.raw`git log --oneline -- src\a.ts`, "A", "A", "A"],
];

describe("read commands with operators, brackets and escapes inside quotes", () => {
  it.each(READS)("%s", (command, ...expected) => {
    MODES.forEach((shell, k) => {
      const reason = readOnlyCommandDenial(command, { shell });
      expect(reason === undefined ? "A" : "R", `${shell}: ${reason}`).toBe(expected[k]);
    });
  });

  it("through the Claude hook, Bash and PowerShell", () => {
    for (const [command, bash, powershell] of READS) {
      expect(pmDenial(command, "Bash") === undefined ? "A" : "R", `Bash: ${command}`).toBe(bash);
      expect(pmDenial(command, "PowerShell") === undefined ? "A" : "R", command).toBe(powershell);
    }
  });

  it("without a shell, the split is the plain one: every operator splits, inside quotes too", () => {
    expect(readOnlyCommandDenial(READS[2]?.[0] ?? "")).toMatch(/not on the read-only allowlist/);
    expect(readOnlyCommandDenial('rg "a|b" src')).toBeTruthy();
  });
});

/**
 * Shapes that run another program or write a file in at least one shell of the mode. "-" is a
 * mode whose verdict isn't asserted.
 */
const SHAPES: [string, string, string, string][] = [
  [`gh api x "a" | rm y`, "R", "R", "R"],
  [`gh api x 'a' ; rm y`, "R", "R", "R"],
  [`gh api x "a | rm y`, "R", "R", "R"],
  [`gh api x 'a | rm y`, "R", "R", "R"],
  [`gh api x "a" && rm y`, "R", "R", "R"],
  [`gh api x "a" || rm y`, "R", "R", "R"],
  [`gh api x "a" & rm y`, "R", "R", "R"],
  [`gh api x ">"&rm y`, "R", "R", "R"],
  [`gh api x "a"\nrm y`, "R", "R", "R"],
  [`gh api x "a\nrm y"`, "R", "R", "R"],
  [`gh api x "a\r\nrm y"`, "R", "R", "R"],
  [`gh api x "$(rm y)"`, "R", "R", "R"],
  [`gh api x "a | b" | rm y`, "R", "R", "R"],
  [`gh api x 'a ; b' ; rm y`, "R", "R", "R"],
  [`gh api x ''| rm y`, "R", "R", "R"],
  [`gh api x $"a | rm y"`, "R", "R", "R"],
  [`gh api x "a $HOME | b" | rm y`, "R", "R", "R"],
  [`gh api x "a" > out.txt`, "R", "R", "R"],
  [`gh api x ">" > out.txt`, "R", "R", "R"],
  [`gh api -X POST x --jq ".a | .b"`, "R", "R", "R"],
  [`gh api x -f a=b --jq ".a | .b"`, "R", "R", "R"],
  [`gh api x --jq ".a" (rm y)`, "R", "R", "R"],
  // bash reads `\"` inside double quotes as a quote; PowerShell and cmd don't.
  [`gh api x "a\\" | rm y"`, "A", "R", "R"],
  [`rg "a\\" (rm y) \\"b" src`, "A", "R", "R"],
  [`rg "a\\" > out.txt \\"b" src`, "A", "R", "R"],
  [`gh api "x\\" -X DELETE \\"y"`, "A", "R", "R"],
  // bash reads `\"` and `\'` outside quotes as plain characters; PowerShell opens a string.
  [`gh api x \\"a | rm y\\"`, "R", "R", "R"],
  [`gh api x \\'a | rm y ' 'z'`, "R", "R", "R"],
  [`rg \\"a > out.txt \\" src`, "R", "R", "R"],
  // A carriage return on its own ends a command in PowerShell.
  [`gh api x\rrm y`, "R", "R", "R"],
  [`gh api x "a" \r rm y`, "R", "R", "R"],
  // Block comments and --%.
  [`gh api x --% "a | rm y"`, "A", "R", "R"],
  [`rg --% "a; b" src`, "A", "R", "R"],
  // A .cmd or .bat program gets its arguments through cmd, quoted only around whitespace.
  [`"rg" "a & rm y" "b"`, "A", "R", "R"],
  // cmd: single quotes are no quotes, `%NAME%` is expanded first.
  [`gh api x 'a | rm y'`, "A", "R", "R"],
  [`rg '>' out.txt`, "A", "R", "R"],
  [`gh api x "%A%| rm y"`, "A", "R", "R"],
  [`gh api x "!A!"`, "A", "R", "R"],
  [`gh api x ^"a | rm y"`, "A", "R", "R"],
  [`rg 'a(b' src`, "A", "A", "R"],
  [`rg '$HOME' src`, "A", "A", "R"],
  [`gh api x !A! y`, "A", "R", "R"],
  // bash reads `\` before a space or a quote as an escape; PowerShell and cmd don't.
  [`rg x\\ --pre=rm .`, "A", "R", "R"],
  [`sort x\\ -o\\ out.txt`, "A", "R", "R"],
];

describe("what a shell would run or write is still split or refused", () => {
  it.each(SHAPES)("%s", (command, ...expected) => {
    MODES.forEach((shell, k) => {
      if (expected[k] === "-") return;
      const reason = readOnlyCommandDenial(command, { shell });
      expect(reason === undefined ? "A" : "R", `${shell}: ${reason}`).toBe(expected[k]);
    });
  });

  it("refuses with a reason that says how to write it", () => {
    expect(readOnlyCommandDenial(`rg '>' out.txt`, { shell: "any" })).toMatch(
      /^a \.cmd or \.bat program gets a quoted/,
    );
    expect(readOnlyCommandDenial(`rg 'a(b' src`, { shell: "any" })).toMatch(
      /^cmd may read the quotes around \( differently/,
    );
    expect(readOnlyCommandDenial(`rg \\"a > out.txt \\" src`, { shell: "posix" })).toMatch(
      /^bash may read the quotes around > differently/,
    );
    expect(readOnlyCommandDenial(`gh api x\rrm y`, { shell: "powershell" })).toMatch(
      /carriage return/,
    );
    expect(readOnlyCommandDenial(`gh api x \u201Ca\u201D`, { shell: "any" })).toMatch(
      /typographic quotes/,
    );
    expect(readOnlyCommandDenial(`rg x\\ --pre=rm .`, { shell: "powershell" })).toMatch(
      /don't read \\ as an escape/,
    );
    expect(readOnlyCommandDenial(`gh api x !A! y`, { shell: "any" })).toMatch(/!NAME!/);
  });
});

describe("the Claude hook reads the PowerShell tool's quotes PowerShell's way", () => {
  // bash reads this as one literal argument; PowerShell doesn't.
  const literalInBash = `rg "a\\" (rm y) \\"b" src`;

  it("in plan mode", () => {
    const plan = new ClaudePolicy("full", ctx, false);
    plan.setPlanning(true);
    expect(plan.denial("Bash", { command: literalInBash })).toBeUndefined();
    expect(plan.denial("PowerShell", { command: literalInBash })).toMatch(/^Plan mode: /);
  });

  it("at the read_only level", () => {
    const agent = new ClaudePolicy("read_only", ctx, false);
    // Bash: a quoted `&` is one argument, and `npm test` is a check.
    expect(agent.denial("Bash", { command: `npm test 'a&rm y'` })).toBeUndefined();
    // PowerShell hands a .cmd program's arguments through cmd.
    expect(agent.denial("PowerShell", { command: `npm test 'a&rm y'` })).toMatch(/\.cmd or \.bat/);
  });
});

describe("each shell's reading of quotes", () => {
  const spans = (c: boolean[] | undefined) =>
    c === undefined ? "?" : c.map((q) => (q ? "q" : ".")).join("");

  it("bash, PowerShell and cmd", () => {
    expect(spans(posixQuotes(`a "b\\" c" 'd\\'`))).toBe("..qqqqqqq.qqqq");
    expect(spans(posixQuotes(`a \\"b c"`))).toBe("?");
    expect(spans(posixQuotes(`a $'b'`))).toBe("?");
    expect(spans(powershellQuotes(`a "b\\" c"`))).toBe("?");
    expect(spans(powershellQuotes(`a "b\\" c "d"`))).toBe("..qqqq...qqq");
    expect(spans(powershellQuotes(`a 'b''c' "d""e"`))).toBe("..qqqqqq.qqqqqq");
    expect(spans(cmdQuotes(`a 'b' "c'd"`))).toBe("......qqqqq");
    expect(spans(cmdQuotes(`a ^"b "c"`))).toBe("......qqq");
    expect(spans(cmdQuotes(`a "%x%"`))).toBe("?");
  });

  it("a line break inside quotes leaves the reading unmade, in every shell", () => {
    for (const lineBreak of ["\n", "\r", "\u0085", "\u2028", "\u2029"]) {
      expect(spans(posixQuotes(`a "b${lineBreak}c"`)), JSON.stringify(lineBreak)).toBe("?");
      expect(spans(posixQuotes(`a 'b${lineBreak}c'`))).toBe("?");
      expect(spans(powershellQuotes(`a "b${lineBreak}c"`))).toBe("?");
      expect(spans(powershellQuotes(`a 'b${lineBreak}c'`))).toBe("?");
      expect(spans(cmdQuotes(`a "b${lineBreak}c"`))).toBe("?");
    }
    // Outside quotes a line break is the split's business, not the reading's.
    expect(spans(posixQuotes(`a "b"\nc`))).toBe("..qqq..");
    expect(spans(cmdQuotes(`a "b"\nc`))).toBe("..qqq..");
  });
});
