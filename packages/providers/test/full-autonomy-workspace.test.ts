import { describe, expect, it } from "vitest";
import { AcpPolicy } from "../src/acp/policy";
import { ClaudePolicy } from "../src/claude/permissions";
import { commandRisk, levelAllows, patchRisk } from "../src/codex/policy";
import { OpenCodePolicy, type PermissionCall } from "../src/opencode/policy";
import { classifyCommand, classifyRead, classifyWrite, type RiskContext } from "../src/policy/risk";

/**
 * Full autonomy covers the whole local workspace (#50, following #70): in any other worktree
 * under `<home>/wt/<project>/...`, ordinary work runs at Full and asks at Auto — reads (as
 * #70 already allowed for the home generally), writes, edits, deletes and dev commands such
 * as `pnpm test`, plus temp directories. The dangerous set still asks at Full: secrets files
 * and credential-looking names anywhere, CodeDen's credential files, destructive writes to
 * the rest of its home (its database included), writes and deletes outside the workspace,
 * force pushes, destructive database commands, and publishing, deploying, signing in or
 * messaging the outside world.
 */
const win: RiskContext = {
  cwd: "C:\\Users\\me\\.codeden\\wt\\codeden\\abc12345",
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  codedenHome: "C:\\Users\\me\\.codeden",
  shell: "powershell",
};
const posix: RiskContext = {
  cwd: "/home/me/.codeden/wt/repo/abc123",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeden",
  shell: "posix",
};
const HOME_WIN = "C:\\Users\\me\\.codeden";
const sibWin = "C:\\Users\\me\\.codeden\\wt\\codeden\\def67890";
const sibPosix = "/home/me/.codeden/wt/repo/zzz999";
const tempWin = "C:\\Users\\me\\AppData\\Local\\Temp\\bench1";

/** Ordinary work in another worktree: runs at Full, asks at Auto. */
const WORKSPACE_WIN = [
  `git -C ${sibWin} status`,
  `git -C ${sibWin} log --oneline -3`,
  `git -C ${sibWin} diff`,
  `git -C ${sibWin} show HEAD`,
  `Get-Content ${sibWin}\\src\\x.ts`,
  `Get-ChildItem ${sibWin}`,
  `Set-Content ${sibWin}\\out.log "hi"`,
  `Remove-Item ${sibWin}\\dist -Recurse`,
  `cd ${sibWin}; pnpm test`,
  `cd ${sibWin}; git status`,
  `pnpm -C ${sibWin} test`,
  `npm --prefix ${sibWin} run typecheck`,
  `Get-Content C:\\Users\\me\\.codeden\\wt\\otherproj\\zzz\\a.ts`,
  `Get-ChildItem C:\\Users\\me\\.codeden\\wt`,
];
const WORKSPACE_POSIX = [
  `git -C ${sibPosix} status`,
  `cat ${sibPosix}/src/a.ts`,
  `rg token ${sibPosix}`,
  `ls ~/.codeden/wt/repo`,
  `cd ${sibPosix} && pnpm test`,
  `echo hi > ${sibPosix}/out.log`,
  `rm -rf ${sibPosix}/dist`,
];

/** The dangerous set in or around the workspace: still asks at Full. */
const DANGEROUS_WIN = [
  `Get-Content ${sibWin}\\.env`,
  `Set-Content ${sibWin}\\.env "x"`,
  `cp ${sibWin}\\.env .\\x.txt`,
  `git -C ${sibWin} push --force`,
  `git -C ${sibWin} branch -D old`,
  `Set-Content C:\\Users\\me\\.codeden\\codeden.db "x"`,
  `Remove-Item C:\\Users\\me\\.codeden\\codeden.db`,
  `Get-Content C:\\Users\\me\\.codeden\\install-token`,
  `Set-Content C:\\Users\\me\\.codeden\\notes.txt "hi"`,
  `Remove-Item C:\\Users\\me\\Documents -Recurse`,
  `Set-Content C:\\Users\\me\\evil.txt "x"`,
  `Set-Content ${sibWin}\\out.log "hi"; Remove-Item C:\\Users\\me\\evil -Recurse`,
  `cp ${sibWin}\\.env ${sibWin}\\x.txt`,
  `cd ${sibWin}; Remove-Item C:\\evil -Recurse`,
  `Set-Content ${sibWin}\\out.log "hi"; git -C ${sibWin} push --force`,
];

/** Publishing, deploying, signing in and messaging: outward, so Full still asks (#50). */
const OUTWARD = [
  "npm publish",
  "pnpm publish",
  "docker push me/app:latest",
  "cargo publish",
  "dotnet nuget push pkg.nupkg",
  "gh release create v1.0.0",
  "vercel deploy",
  "wrangler deploy",
  "fly deploy",
  "gh pr create --fill",
  "gh issue comment 50 --body hi",
  "gh auth login",
  "docker login",
  "npm login",
  "gcloud auth login",
  "az login",
  "cargo login",
];

const powerShell = (level: "auto" | "full") => new ClaudePolicy(level, win);
const bash = (level: "auto" | "full") => new ClaudePolicy(level, posix);

describe("Full autonomy covers sibling worktrees (#50, following #70)", () => {
  it("classifies sibling-worktree writes as work Full allows, below Full's dangerous set", () => {
    const write = classifyWrite(`${sibWin}\\src\\x.ts`, win);
    expect(write).toMatchObject({ risky: true, action: "outside_worktree", fullAllows: true });
    expect(write).not.toMatchObject({ codeden: true });
    expect(levelAllows("auto", write)).toBe(false);
    expect(levelAllows("full", write)).toBe(true);
    // A home read keeps #70's verdict (codeden, refused read-only); a secrets file in a
    // sibling worktree is never ordinary workspace work.
    expect(classifyRead(`${sibWin}\\src\\x.ts`, win)).toMatchObject({
      risky: true,
      codeden: true,
      fullAllows: true,
    });
    const secret = classifyWrite(`${sibWin}\\.env`, win);
    expect(secret.risky && secret.fullAllows !== true).toBe(true);
    expect(levelAllows("full", secret)).toBe(false);
    expect(levelAllows("full", classifyRead(`${sibWin}\\.env`, win))).toBe(false);
  });

  it("Claude: git inspect, reads, writes, deletes and dev commands in a sibling run at Full", () => {
    for (const command of WORKSPACE_WIN) {
      expect(powerShell("full").gate("PowerShell", { command }).ask, command).toBe(false);
      expect(powerShell("auto").gate("PowerShell", { command }).ask, command).toBe(true);
    }
    for (const command of WORKSPACE_POSIX) {
      expect(bash("full").gate("Bash", { command }).ask, command).toBe(false);
      expect(bash("auto").gate("Bash", { command }).ask, command).toBe(true);
    }
    const full = powerShell("full");
    expect(full.gate("Read", { file_path: `${sibWin}\\src\\x.ts` }).ask).toBe(false);
    expect(full.gate("Edit", { file_path: `${sibWin}\\src\\x.ts` }).ask).toBe(false);
    expect(full.gate("Grep", { pattern: "foo", path: sibWin }).ask).toBe(false);
    expect(full.gate("Glob", { path: sibWin, pattern: "**/*.ts" }).ask).toBe(false);
    const auto = powerShell("auto");
    expect(auto.gate("Read", { file_path: `${sibWin}\\src\\x.ts` }).ask).toBe(true);
    expect(auto.gate("Edit", { file_path: `${sibWin}\\src\\x.ts` }).ask).toBe(true);
    expect(auto.gate("Grep", { pattern: "foo", path: sibWin }).ask).toBe(true);
  });

  it("OpenCode, ACP and Codex: the same workspace work runs at Full", () => {
    const shell = (command: string): PermissionCall => ({
      request: { id: "p", sessionID: "s", action: "shell", resources: [command] },
      toolName: "shell",
      toolInput: { command },
    });
    const openCode = new OpenCodePolicy("full", win);
    for (const command of WORKSPACE_WIN) {
      expect(openCode.decide(shell(command)), command).toEqual({ kind: "allow" });
    }
    expect(
      openCode.decide({
        request: {
          id: "p",
          sessionID: "s",
          action: "read",
          resources: [`${sibWin}\\src\\x.ts`],
        },
      }),
    ).toEqual({ kind: "allow" });
    expect(
      openCode.decide({
        request: { id: "p", sessionID: "s", action: "edit", resources: [`${sibWin}\\src\\x.ts`] },
        toolName: "edit",
        toolInput: { path: `${sibWin}\\src\\x.ts` },
      }),
    ).toEqual({ kind: "allow" });

    const acp = new AcpPolicy("full", win);
    for (const command of WORKSPACE_WIN) {
      expect(acp.decide({ kind: "execute", rawInput: { command } } as never), command).toEqual({
        kind: "allow",
      });
    }
    const acpPosix = new AcpPolicy("full", posix);
    expect(
      acpPosix.decide({ kind: "read", rawInput: { path: `${sibPosix}/src/a.ts` } } as never),
    ).toEqual({ kind: "allow" });
    expect(
      acpPosix.decide({
        kind: "edit",
        rawInput: { path: `${sibPosix}/src/a.ts` },
      } as never),
    ).toEqual({ kind: "allow" });

    for (const command of WORKSPACE_WIN) {
      expect(levelAllows("full", commandRisk([command], win)), command).toBe(true);
      expect(levelAllows("auto", commandRisk([command], win)), command).toBe(false);
    }
    expect(levelAllows("full", patchRisk([`${sibWin}\\src\\x.ts`], null, win))).toBe(true);
    expect(levelAllows("auto", patchRisk([`${sibWin}\\src\\x.ts`], null, win))).toBe(false);
  });

  it("temp directories and ordinary dev commands in the own worktree run at Full", () => {
    for (const command of [
      `Set-Content ${tempWin}\\out.log "hi"`,
      `Set-Content $env:TEMP\\bench-out.log "hi"`,
      `cd ${tempWin}; pnpm test`,
      `cd $env:TEMP\\bench1; pnpm test`,
      `Remove-Item ${tempWin}\\out.log`,
      `mkdir ${tempWin}\\sub`,
      "pnpm test",
      "pnpm install",
      "npm run typecheck",
      "git status",
      "git push origin main",
    ]) {
      expect(powerShell("full").gate("PowerShell", { command }).ask, command).toBe(false);
    }
    for (const command of ["echo hi > /tmp/bench-out.log", "cd /tmp/bench1 && pnpm test"]) {
      expect(bash("full").gate("Bash", { command }).ask, command).toBe(false);
    }
  });

  it("only worktree reads run at Full; the database, settings and logs keep asking (#70 review narrowing)", () => {
    for (const command of [
      `Get-Content C:\\Users\\me\\.codeden\\codeden.db`,
      `Get-Content C:\\Users\\me\\.codeden\\settings.json`,
      `Get-Content C:\\Users\\me\\.codeden\\logs\\x.log`,
    ]) {
      expect(powerShell("full").gate("PowerShell", { command }).ask, command).toBe(true);
      expect(powerShell("auto").gate("PowerShell", { command }).ask, command).toBe(true);
    }
    expect(
      powerShell("full").gate("Read", { file_path: "C:\\Users\\me\\.codeden\\codeden.db" }).ask,
    ).toBe(true);
    // A worktree read beside them still runs at Full.
    expect(
      powerShell("full").gate("PowerShell", {
        command: `Get-Content ${sibWin}\\src\\x.ts`,
      }).ask,
    ).toBe(false);
  });

  it("the dangerous set still asks at Full, in a sibling worktree included", () => {
    for (const command of DANGEROUS_WIN) {
      expect(powerShell("full").gate("PowerShell", { command }).ask, command).toBe(true);
      expect(levelAllows("full", classifyCommand(command, win)), command).toBe(false);
    }
    for (const command of [
      `cat ${sibPosix}/.env`,
      `git -C ${sibPosix} push --force`,
      `echo x > /home/me/.codeden/notes.txt`,
    ]) {
      expect(bash("full").gate("Bash", { command }).ask, command).toBe(true);
    }
  });

  it("publishing, deploying, signing in and messaging still ask at Full", () => {
    for (const command of OUTWARD) {
      expect(powerShell("full").gate("PowerShell", { command }).ask, command).toBe(true);
      expect(levelAllows("full", classifyCommand(command, win)), command).toBe(false);
    }
    // A dry run publishes nothing, and reading with these tools stays free.
    for (const command of [
      "npm publish --dry-run",
      "gh pr view 51",
      "gh issue view 50",
      "docker ps",
    ]) {
      expect(powerShell("full").gate("PowerShell", { command }).ask, command).toBe(false);
    }
  });

  it("a benign home/workspace read never hides a dangerous later (or earlier) segment (#70 review, blocking 1)", () => {
    const benign = [
      `Get-Content ${HOME_WIN}\\settings.json`,
      `Get-Content ${sibWin}\\src\\x.ts`,
      `git -C ${sibWin} status`,
    ];
    const dangerous = [
      "Remove-Item C:\\Users\\me\\Documents -Recurse",
      "git push --force origin main",
      `Get-Content ${HOME_WIN}\\install-token`,
      "Set-Content C:\\evil.txt x",
      "npm publish",
    ];
    for (const first of benign) {
      for (const second of dangerous) {
        for (const command of [`${first}; ${second}`, `${second}; ${first}`]) {
          expect(powerShell("full").gate("PowerShell", { command }).ask, command).toBe(true);
          expect(levelAllows("full", classifyCommand(command, win)), command).toBe(false);
        }
      }
    }
    // One command naming both files (PowerShell variable syntax), either order.
    const db = String.raw`\${C:\Users\me\.codeden\codeden.db}`;
    const runner = String.raw`\${C:\Users\me\.codeden\runner\runner.json}`;
    for (const args of [`${db} ${runner}`, `${runner} ${db}`]) {
      const command = `Get-Content ${args}`;
      expect(powerShell("full").gate("PowerShell", { command }).ask, command).toBe(true);
    }
    for (const command of [
      "cat /home/me/.codeden/settings.json; rm -rf /home/me/Documents",
      "rm -rf /home/me/Documents; cat /home/me/.codeden/settings.json",
      // The reviewer's exact credential-hiding cases, both orders, nested and multi-arg.
      "cat /home/me/.codeden/codeden.db; cat /home/me/.codeden/runner/runner.json",
      "cat /home/me/.codeden/runner/runner.json; cat /home/me/.codeden/codeden.db",
      "cat /home/me/.codeden/settings.json /home/me/.codeden/install-token",
      "bash -c 'cat /home/me/.codeden/codeden.db; cat /home/me/.codeden/runner/runner.json'",
    ]) {
      expect(bash("full").gate("Bash", { command }).ask, command).toBe(true);
    }
  });

  it("Windows aliases of credential files still ask at Full (#70 review, blocking 2)", () => {
    const full = powerShell("full");
    for (const file_path of [
      `${HOME_WIN}\\runner\\runner.json.`,
      `${HOME_WIN}\\runner\\runner.json::$DATA`,
      `${HOME_WIN}\\runner\\runner.json:stream`,
      `${HOME_WIN}\\runner\\RUNNER~1.JSON`,
      `${HOME_WIN}\\INSTAL~1`,
      `${HOME_WIN}\\install-token.`,
      `${HOME_WIN}\\install-token::$DATA`,
    ]) {
      expect(full.gate("Read", { file_path }).ask, file_path).toBe(true);
      expect(levelAllows("full", classifyRead(file_path, win)), file_path).toBe(false);
    }
    // Listing a credential folder asks, unlike listing the home generally.
    for (const command of [
      `Get-ChildItem ${HOME_WIN}\\runner`,
      `Get-ChildItem ${HOME_WIN}\\runner\\mcp`,
      `Get-Content ${HOME_WIN}\\runner\\runner.json.`,
    ]) {
      expect(full.gate("PowerShell", { command }).ask, command).toBe(true);
    }
    // The same aliases through a shell read ask too, not only through the Read tool.
    for (const command of [
      `Get-Content ${HOME_WIN}\\runner\\runner.json.`,
      `Get-Content ${HOME_WIN}\\runner\\runner.json::$DATA`,
      `Get-Content ${HOME_WIN}\\runner\\RUNNER~1.JSON`,
      `Get-Content ${HOME_WIN}\\INSTAL~1`,
    ]) {
      expect(full.gate("PowerShell", { command }).ask, command).toBe(true);
    }
    // The same aliasing on an ordinary secrets file asks as secrets access.
    for (const command of [
      "Get-Content C:\\Users\\me\\.ssh\\id_rsa.",
      "Get-Content C:\\Users\\me\\.ssh\\id_rsa::$DATA",
    ]) {
      expect(full.gate("PowerShell", { command }).ask, command).toBe(true);
    }
  });

  it("gh verbs and methods cannot hide behind valued flags or compact forms (#70 review, blocking 3)", () => {
    const full = powerShell("full");
    for (const command of [
      "gh pr -R owner/repo merge 1",
      "gh pr -R o/r merge",
      "gh release -R o/r create v1",
      "gh release -R o/r create",
      "gh -R o/r pr merge 1",
      "gh api -XPOST /x",
      "gh api --method=POST /x",
      "gh api -X POST /x",
      "gh api --method POST /x",
      "curl -X POST https://example.com",
      "curl --json '{}' https://example.com",
      "Invoke-RestMethod https://example.com -Method Post -Body @{}",
      "iwr https://example.com -Method:Post",
      "docker image push me/x",
      "redis-cli --raw del mykey",
    ]) {
      expect(full.gate("PowerShell", { command }).ask, command).toBe(true);
    }
    for (const command of [
      "gh pr -R o/r view 1",
      "gh release -R o/r view v1",
      "gh api /user",
      "gh api -X GET /x",
      "curl -X GET https://example.com",
      "redis-cli --raw get mykey",
    ]) {
      expect(full.gate("PowerShell", { command }).ask, command).toBe(false);
    }
  });

  it("globbing worktrees runs at Full; globbing the rest of the home keeps asking (#70 review)", () => {
    const full = powerShell("full");
    expect(full.gate("Glob", { path: HOME_WIN, pattern: "*.log" }).ask).toBe(true);
    expect(powerShell("auto").gate("Glob", { path: HOME_WIN, pattern: "*.log" }).ask).toBe(true);
    expect(full.gate("Glob", { path: HOME_WIN, pattern: "**/install-token" }).ask).toBe(true);
    expect(full.gate("Glob", { path: sibWin, pattern: "**/*.ts" }).ask).toBe(false);
  });

  it("the home by its 8.3 short name still asks at Full, and a may-train model gets no sibling allowance (#94)", () => {
    const full = powerShell("full");
    for (const command of [
      "Get-Content C:\\Users\\me\\CODEDE~1\\codeden.db",
      "Get-Content C:\\Users\\me\\CODEDE~1\\settings.json",
      "Get-ChildItem C:\\Users\\me\\CODEDE~1\\logs",
      `Get-Content C:\\Users\\me\\CODEDE~1\\wt\\codeden\\def67890\\src\\x.ts; Get-Content C:\\Users\\me\\CODEDE~1\\codeden.db`,
    ]) {
      expect(full.gate("PowerShell", { command }).ask, command).toBe(true);
      expect(levelAllows("full", classifyCommand(command, win)), command).toBe(false);
    }
    // The sibling itself, by the short home, is the usual #50 allowance at Full.
    expect(
      full.gate("PowerShell", {
        command: "Get-Content C:\\Users\\me\\CODEDE~1\\wt\\codeden\\def67890\\src\\x.ts",
      }).ask,
    ).toBe(false);
    const mayTrain = new ClaudePolicy("full", { ...win, modelMayTrain: true });
    expect(
      mayTrain.gate("PowerShell", {
        command: "Get-Content C:\\Users\\me\\CODEDE~1\\wt\\codeden\\def67890\\src\\x.ts",
      }).ask,
    ).toBe(true);
    expect(mayTrain.gate("PowerShell", { command: `Get-Content ${sibWin}\\src\\x.ts` }).ask).toBe(
      true,
    );
    expect(mayTrain.gate("PowerShell", { command: "Get-Content src\\x.ts" }).ask).toBe(false);
  });

  it("read-only sessions still refuse CodeDen's home, sibling worktrees included (#70)", () => {
    const readOnly = new ClaudePolicy("read_only", posix);
    expect(readOnly.denial("Read", { file_path: `${sibPosix}/src/a.ts` })).toMatch(/off limits/);
    expect(readOnly.denial("Read", { file_path: "/home/me/.codeden/codeden.db" })).toMatch(
      /off limits/,
    );
    expect(readOnly.denial("Bash", { command: `git -C ${sibPosix} status` })).toMatch(/off limits/);
  });
});
