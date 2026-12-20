import { classifyCommand, classifyRead } from "./packages/providers/src/policy/risk.ts";
import { parseShell } from "./packages/providers/src/policy/shell.ts";
import { inWorktrees, codedenAccess } from "./packages/providers/src/policy/codeden-home.ts";
const ROOT = "D:\\CodeDen\\wt";
const sib = `${ROOT}\\proj\\sib12345`;
const ctx = {
  cwd: "C:\\Users\\me\\.codeden\\wt\\proj\\abc12345",
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  codedenHome: "C:\\Users\\me\\.codeden",
  codedenWorktreeRoots: [ROOT],
  shell: "powershell",
} as const;
for (const cmd of [
  `Get-Content ${sib}\\src\\x.ts`,
  `rg token D:\\CodeDen`,
  `rg token ${sib}`,
]) {
  const parsed = parseShell(cmd, "powershell");
  console.log("\nCMD", cmd);
  console.log(" parsed reads/writes:", JSON.stringify(parsed[0]?.reads), JSON.stringify(parsed[0]?.writes));
  console.log(" classifyCommand:", JSON.stringify(classifyCommand(cmd, ctx)));
  console.log(" inWorktrees(read target):", inWorktrees(`${sib}\\src\\x.ts`, ctx), "access:", codedenAccess(`${sib}\\src\\x.ts`, ctx));
}
console.log("\nclassifyRead sib:", JSON.stringify(classifyRead(`${sib}\\src\\x.ts`, ctx)));
