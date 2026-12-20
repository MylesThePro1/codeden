import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import { levelAllows } from "../src/codex/policy";
import { classifyCommand, classifyRead, classifyWrite, type RiskContext } from "../src/policy/risk";

/**
 * A configured workspaces folder outside the home (#172) is treated exactly
 * like `<home>/wt/` (#50, #94): sibling worktrees there ask at Auto, ordinary
 * work and reads run at Full, read-only sessions refuse reads, destructive git
 * and secrets still ask, and a model that may train withdraws the allowance.
 */
const ROOT = "D:\\CodeDen\\wt";
const sib = `${ROOT}\\proj\\sib12345`;
const own = `${ROOT}\\proj\\own12345`;
const win: RiskContext = {
  cwd: "C:\\Users\\me\\.codeden\\wt\\proj\\abc12345",
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  codedenHome: "C:\\Users\\me\\.codeden",
  codedenWorktreeRoots: [ROOT],
  shell: "powershell",
};
const winOwn: RiskContext = { ...win, cwd: own };

const WORK = [
  `git -C ${sib} status`,
  `git -C ${sib} log --oneline -3`,
  `Get-Content ${sib}\\src\\x.ts`,
  `Set-Content ${sib}\\out.log "hi"`,
  `cd ${sib}; pnpm test`,
  `pnpm -C ${sib} test`,
  // Differing case and drive spelling still name the same sibling folder.
  `get-content d:\\codeden\\WT\\PROJ\\SIB12345\\src\\x.ts`,
];

describe("workspaces on a configured root outside the home (#172)", () => {
  it("sibling work there asks at Auto and runs at Full, like <home>/wt", () => {
    const write = classifyWrite(`${sib}\\src\\x.ts`, win);
    expect(write).toMatchObject({ risky: true, action: "outside_worktree", fullAllows: true });
    expect(write).not.toMatchObject({ codeden: true });
    expect(levelAllows("auto", write)).toBe(false);
    expect(levelAllows("full", write)).toBe(true);
    expect(classifyRead(`${sib}\\src\\x.ts`, win)).toMatchObject({
      risky: true,
      codeden: true,
      fullAllows: true,
    });
    const full = new ClaudePolicy("full", win);
    const auto = new ClaudePolicy("auto", win);
    for (const command of WORK) {
      expect(full.gate("PowerShell", { command }).ask, command).toBe(false);
      expect(auto.gate("PowerShell", { command }).ask, command).toBe(true);
    }
    expect(full.gate("Read", { file_path: `${sib}\\src\\x.ts` }).ask).toBe(false);
    expect(auto.gate("Read", { file_path: `${sib}\\src\\x.ts` }).ask).toBe(true);
    expect(full.gate("Edit", { file_path: `${sib}\\src\\x.ts` }).ask).toBe(false);
    expect(auto.gate("Glob", { path: sib, pattern: "**/*.ts" }).ask).toBe(true);
    expect(full.gate("Glob", { path: sib, pattern: "**/*.ts" }).ask).toBe(false);
  });

  it("read-only sessions refuse sibling reads there", () => {
    const readOnly = new ClaudePolicy("read_only", win);
    expect(readOnly.denial("Read", { file_path: `${sib}\\src\\x.ts` })).toMatch(/off limits/);
    expect(
      readOnly.denial("PowerShell", { command: `Get-Content ${sib}\\src\\x.ts` }),
    ).toMatch(/off limits/);
  });

  it("destructive git and secrets in a sibling still ask at Full", () => {
    const full = new ClaudePolicy("full", win);
    for (const command of [
      `git -C ${sib} reset --hard`,
      `git -C ${sib} clean -fdx`,
      `Get-Content ${sib}\\.env`,
      `Set-Content ${sib}\\.env "x"`,
      `git -C ${sib} push --force`,
    ]) {
      expect(full.gate("PowerShell", { command }).ask, command).toBe(true);
    }
    expect(levelAllows("full", classifyWrite(`${sib}\\.env`, win))).toBe(false);
    expect(levelAllows("full", classifyRead(`${sib}\\.env`, win))).toBe(false);
    expect(
      levelAllows(
        "full",
        classifyCommand(`git -C ${sib} reset --hard`, win),
      ),
    ).toBe(false);
  });

  it("a model that may train gets no sibling allowance there, but its own worktree is free", () => {
    const mayTrain: RiskContext = { ...win, modelMayTrain: true };
    const full = new ClaudePolicy("full", mayTrain);
    expect(full.gate("PowerShell", { command: `Get-Content ${sib}\\src\\x.ts` }).ask).toBe(true);
    expect(full.gate("Read", { file_path: `${sib}\\src\\x.ts` }).ask).toBe(true);
    expect(levelAllows("full", classifyWrite(`${sib}\\src\\x.ts`, mayTrain))).toBe(false);

    const ownFull = new ClaudePolicy("full", { ...winOwn, modelMayTrain: true });
    expect(ownFull.gate("Read", { file_path: `${own}\\src\\x.ts` }).ask).toBe(false);
    expect(ownFull.gate("Edit", { file_path: `${own}\\src\\x.ts` }).ask).toBe(false);
    expect(classifyRead(`${own}\\src\\x.ts`, { ...winOwn, modelMayTrain: true })).toEqual({
      risky: false,
    });
    expect(
      ownFull.gate("PowerShell", { command: `Get-Content ${own}\\src\\x.ts` }).ask,
    ).toBe(false);
  });

  it("a search from the folder above the root sweeps siblings: asks at Auto, refused read-only", () => {
    const auto = new ClaudePolicy("auto", win);
    expect(auto.gate("PowerShell", { command: `rg token D:\\CodeDen` }).ask).toBe(true);
    const readOnly = new ClaudePolicy("read_only", win);
    expect(
      readOnly.denial("PowerShell", { command: `rg token D:\\CodeDen` }),
    ).toBeTruthy();
    // Outside every managed root and the workspace it is an ordinary read.
    expect(classifyRead("D:\\other\\a.ts", win)).toEqual({ risky: false });
    expect(classifyWrite("D:\\other\\a.ts", win)).toMatchObject({ risky: true });
    expect(levelAllows("full", classifyWrite("D:\\other\\a.ts", win))).toBe(false);
  });

  it("without the configured root, the D: folder is ordinary outside work", () => {
    const plain: RiskContext = { ...win, codedenWorktreeRoots: undefined };
    expect(levelAllows("full", classifyWrite(`${sib}\\src\\x.ts`, plain))).toBe(false);
    expect(classifyRead(`${sib}\\src\\x.ts`, plain)).toEqual({ risky: false });
  });
});
