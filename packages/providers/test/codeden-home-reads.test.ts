import { describe, expect, it } from "vitest";
import { ClaudePolicy } from "../src/claude/permissions";
import { assessClaudeTool } from "../src/claude/tools";
import { classifyCommand, classifyRead, type RiskContext } from "../src/policy/risk";

/**
 * CodeDen's whole home is guarded for agents (#320, #94), not only its credential files: the
 * SQLite database (and its `-wal`/`-shm`/`.owner` files) holds other sessions' transcripts,
 * inbox items and MCP token hashes; settings, logs, backups, `orchestrator/`, `runner/` and
 * `server.json` hold the rest. Reading, listing, copying or searching any of that asks at every
 * level, Full included, however it is spelled (`sqlite3`, `strings`, `cp`, `Get-Content`,
 * `type`, `findstr`/`rg` over the database, a relative path after `cd` into the home,
 * `$CODEDEN_HOME`, an 8.3 short name). Full may read and work in other sessions' worktrees
 * under `wt/` (#50), but not its credentials or secret-looking files, and a session whose model
 * may train gets no sibling-worktree allowance at all (#10, #94). Read-only sessions refuse it
 * all. CodeDen state reaches agents through its MCP tools instead.
 */
const posix: RiskContext = {
  cwd: "/home/me/.codeden/wt/repo/abc123",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/home/me/.codeden",
};
const win: RiskContext = {
  cwd: "C:\\Users\\me\\.codeden\\wt\\repo\\abc123",
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Users\\me\\AppData\\Local\\Temp"],
  codedenHome: "C:\\Users\\me\\.codeden",
};
/** A custom `CODEDEN_HOME` outside the user's home folder. */
const custom: RiskContext = {
  cwd: "/data/codeden-dev/wt/repo/abc123",
  platform: "linux",
  home: "/home/me",
  tempRoots: ["/tmp"],
  codedenHome: "/data/codeden-dev",
};

const guarded = (command: string, ctx: RiskContext) => {
  const r = classifyCommand(command, ctx);
  return r.risky && r.codeden === true;
};

/** Reads, listings, searches and copies of the database and the runner's folder. */
const POSIX_READS = [
  "cat ~/.codeden/codeden.db",
  "cat /home/me/.codeden/codeden.db-wal",
  "head -c 100 $CODEDEN_HOME/codeden.db-shm",
  'sqlite3 ~/.codeden/codeden.db "select * from events"',
  "sqlite3 -readonly $CODEDEN_HOME/codeden.db .tables",
  "ls ~/.codeden",
  "ls -la $CODEDEN_HOME/runner",
  "ls /home/me/.codeden/runner/",
  "cat ~/.codeden/runner/runner.log",
  "cat ~/.codeden/runner/*",
  "rg token ~/.codeden/runner",
  "rg factory_report_findings ~/.codeden/codeden.db",
  "grep -a findings ~/.codeden/codeden.db",
  "cp ~/.codeden/codeden.db /tmp/db",
  "cp -r $CODEDEN_HOME/runner /tmp/r",
  "cat ~/.codeden/settings.json",
  "cat ~/.codeden/codeden.db.owner",
  "cat ~/.codeden/server.json",
  "ls ~/.codeden/orchestrator",
  "cat ~/.codeden/logs/server.log",
  "tail -f ~/.codeden/logs/server.log",
  "ls ~/.codeden/backups",
  "cd ~/.codeden && sqlite3 codeden.db .dump",
  "cd ~/.codeden && ls",
  "python3 -c 'print(1)' ~/.codeden/codeden.db",
  "strings ~/.codeden/codeden.db",
  "xxd ~/.codeden/codeden.db-wal",
  "find ~/.codeden -name '*.db'",
];

/** PowerShell and cmd reads, listings, searches and copies of the database and the home. */
const WIN_READS = [
  "Get-Content $env:CODEDEN_HOME\\codeden.db",
  "Get-Content C:\\Users\\me\\.codeden\\codeden.db-wal",
  "Get-Content C:\\Users\\me\\.codeden\\codeden.db.owner",
  "sqlite3 C:\\Users\\me\\.codeden\\codeden.db .tables",
  "strings C:\\Users\\me\\.codeden\\codeden.db",
  "Get-ChildItem $env:CODEDEN_HOME",
  "Get-ChildItem C:\\Users\\me\\.codeden\\runner",
  "Get-ChildItem C:\\Users\\me\\.codeden\\backups",
  "Get-ChildItem C:\\Users\\me\\.codeden\\orchestrator",
  "dir %USERPROFILE%\\.codeden",
  "type %CODEDEN_HOME%\\settings.json",
  "type C:\\Users\\me\\.codeden\\server.json",
  "Copy-Item $env:CODEDEN_HOME\\codeden.db $env:TEMP\\db",
  "cp $CODEDEN_HOME\\codeden.db-shm C:\\Temp\\db",
  "Select-String -Pattern findings -Path C:\\Users\\me\\.codeden\\codeden.db",
  "findstr findings C:\\Users\\me\\.codeden\\codeden.db",
  "findstr /s findings C:\\Users\\me\\.codeden\\*.db",
  "rg findings C:\\Users\\me\\.codeden\\codeden.db",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell variable, not a template
  "Get-Content ${env:CODEDEN_HOME}\\logs\\server.log",
  "cd C:\\Users\\me\\.codeden; Get-Content codeden.db",
  "cd C:\\Users\\me\\.codeden; sqlite3 codeden.db .dump",
];

describe("CodeDen's whole home: the classifier (#320)", () => {
  it("reading, listing, searching or copying the database and the runner folder asks", () => {
    for (const cmd of POSIX_READS) {
      expect(guarded(cmd, posix), cmd).toBe(true);
    }
  });

  it("a custom CODEDEN_HOME is guarded the same way", () => {
    for (const cmd of [
      "cat /data/codeden-dev/codeden.db",
      "sqlite3 /data/codeden-dev/codeden.db .tables",
      "ls /data/codeden-dev",
      "ls $CODEDEN_HOME/runner",
      "cp /data/codeden-dev/codeden.db-wal /tmp/x",
      "rg x /data/codeden-dev/runner",
    ]) {
      expect(guarded(cmd, custom), cmd).toBe(true);
    }
  });

  it("PowerShell and cmd reads of the database and the runner folder ask", () => {
    for (const cmd of WIN_READS) {
      expect(guarded(cmd, win), cmd).toBe(true);
    }
  });

  it("Claude's Read, Grep and Glob of the home ask", () => {
    for (const file_path of [
      "/home/me/.codeden/codeden.db",
      "/home/me/.codeden/codeden.db-wal",
      "/home/me/.codeden/settings.json",
      "/home/me/.codeden/logs/server.log",
      "/home/me/.codeden/runner/runner.log",
      "~/.codeden/backups/settings.json",
    ]) {
      expect(assessClaudeTool("Read", { file_path }, posix), file_path).toMatchObject({
        risky: true,
        codeden: true,
      });
      expect(classifyRead(file_path, posix), file_path).toMatchObject({ codeden: true });
    }
    for (const input of [
      { pattern: "findings", path: "/home/me/.codeden/logs" },
      { pattern: "findings", path: "/home/me/.codeden/codeden.db" },
    ]) {
      expect(assessClaudeTool("Grep", input, posix), JSON.stringify(input)).toMatchObject({
        codeden: true,
      });
    }
    for (const input of [
      { path: "/home/me/.codeden", pattern: "*.db" },
      { path: "/home/me/.codeden", pattern: "logs/*.log" },
      { path: "/home/me/.codeden", pattern: "**/*.log" },
      { pattern: "/home/me/.codeden/runner/*" },
    ]) {
      expect(assessClaudeTool("Glob", input, posix), JSON.stringify(input)).toMatchObject({
        codeden: true,
      });
    }
  });

  it("the session's own worktree under the home stays readable", () => {
    for (const cmd of [
      "cat /home/me/.codeden/wt/repo/abc123/src/a.ts",
      "cat src/a.ts",
      "ls",
      "ls /home/me/.codeden/wt/repo/abc123",
      "rg token .",
      "rg token /home/me/.codeden/wt/repo/abc123",
      "cp src/a.ts /tmp/a.ts",
      "cat $CODEDEN_HOME/wt/repo/abc123/package.json",
      "cd ~/.codeden/wt/repo/abc123 && pnpm build",
    ]) {
      expect(classifyCommand(cmd, posix), cmd).toEqual({ risky: false });
    }
    expect(
      assessClaudeTool("Read", { file_path: "/home/me/.codeden/wt/repo/abc123/src/a.ts" }, posix),
    ).toEqual({ risky: false });
    expect(
      assessClaudeTool(
        "Glob",
        { path: "/home/me/.codeden/wt/repo/abc123", pattern: "**/*" },
        posix,
      ),
    ).toEqual({ risky: false });
    expect(classifyCommand("Get-Content src\\a.ts", win)).toEqual({ risky: false });
    expect(
      classifyCommand("Get-Content C:\\Users\\me\\.codeden\\wt\\repo\\abc123\\src\\a.ts", win),
    ).toEqual({ risky: false });
  });

  it("another session's worktree under the home asks", () => {
    for (const cmd of [
      "cat /home/me/.codeden/wt/repo/zzz999/src/a.ts",
      "cat ../zzz999/src/a.ts",
      "ls ~/.codeden/wt/repo",
      "ls ~/.codeden/wt/other/def456",
      "rg token ~/.codeden/wt",
    ]) {
      expect(guarded(cmd, posix), cmd).toBe(true);
    }
    expect(
      assessClaudeTool("Read", { file_path: "/home/me/.codeden/wt/repo/zzz999/src/a.ts" }, posix),
    ).toMatchObject({ codeden: true });
    expect(guarded("Get-Content C:\\Users\\me\\.codeden\\wt\\repo\\zzz999\\src\\a.ts", win)).toBe(
      true,
    );
  });

  it("leaves the rest of the machine alone", () => {
    for (const cmd of ["cat ~/notes.txt", "ls ~", "ls /home/me/projects", "cat /etc/hosts"]) {
      expect(classifyCommand(cmd, posix), cmd).toEqual({ risky: false });
    }
    // Without the session's home the rule is off.
    const { codedenHome: _, ...noHome } = posix;
    expect(classifyRead("/home/me/.codeden/codeden.db", noHome)).toEqual({ risky: false });
  });
});

describe("CodeDen's whole home: every level (#320)", () => {
  it("Claude asks under Auto and Full for the home, reads worktrees at Full, and refuses at Read-only", () => {
    const auto = new ClaudePolicy("auto", posix);
    for (const command of POSIX_READS) {
      expect(auto.gate("Bash", { command }), `auto: ${command}`).toMatchObject({ ask: true });
    }
    expect(auto.gate("Read", { file_path: "/home/me/.codeden/codeden.db" })).toMatchObject({
      ask: true,
    });
    expect(
      auto.gate("Bash", { command: "cat /home/me/.codeden/wt/repo/zzz999/src/a.ts" }),
    ).toMatchObject({ ask: true });
    // #50 (narrowed on #70 review, #94): Full reads other sessions' worktrees under `wt/`,
    // but the database (every spelling and tool), settings, logs, backups, `orchestrator/`,
    // `runner/` and the home itself keep asking at Full.
    const full = new ClaudePolicy("full", posix);
    expect(
      full.gate("Bash", { command: "cat /home/me/.codeden/wt/repo/zzz999/src/a.ts" }),
    ).toMatchObject({ ask: false });
    for (const command of POSIX_READS) {
      expect(full.gate("Bash", { command }), `full: ${command}`).toMatchObject({ ask: true });
    }
    const fullWin = new ClaudePolicy("full", win);
    for (const command of WIN_READS) {
      expect(fullWin.gate("PowerShell", { command }), `full: ${command}`).toMatchObject({
        ask: true,
      });
    }
    for (const command of [
      "cat ~/.codeden/runner/runner.json",
      "cat ~/.codeden/token",
      "cp ~/.codeden/codeden.db /tmp/db",
    ]) {
      expect(full.gate("Bash", { command }), `full: ${command}`).toMatchObject({ ask: true });
    }
    expect(full.gate("Read", { file_path: "/home/me/.codeden/codeden.db" })).toMatchObject({
      ask: true,
    });
    expect(full.gate("Read", { file_path: "/home/me/.codeden/runner/runner.json" })).toMatchObject({
      ask: true,
    });
    expect(full.gate("Bash", { command: "cat src/a.ts" })).toMatchObject({ ask: false });
    const readOnly = new ClaudePolicy("read_only", posix);
    expect(readOnly.denial("Bash", { command: "sqlite3 ~/.codeden/codeden.db .tables" })).toMatch(
      /off limits/,
    );
    expect(readOnly.denial("Read", { file_path: "src/a.ts" })).toBeUndefined();
  });

  it("8.3 short names and Win32 aliases of the home ask at Full, and read-only refuses them (#94)", () => {
    const full = new ClaudePolicy("full", win);
    const auto = new ClaudePolicy("auto", win);
    const readOnly = new ClaudePolicy("read_only", win);
    // The home folder itself by its short name: every tool that could read the database,
    // settings, logs or a credential file through it asks, classifier and gate alike.
    for (const command of [
      "Get-Content C:\\Users\\me\\CODEDE~1\\codeden.db",
      "Get-Content C:\\Users\\me\\CODEDE~10\\codeden.db",
      "Get-Content C:\\Users\\me\\CODEDE~1\\settings.json",
      "Get-Content C:\\Users\\me\\CODEDE~1\\server.json",
      "Get-ChildItem C:\\Users\\me\\CODEDE~1",
      "Get-ChildItem C:\\Users\\me\\CODEDE~1\\logs",
      "Get-ChildItem C:\\Users\\me\\CODEDE~1\\runner",
      "Get-Content C:\\Users\\me\\CODEDE~1\\INSTAL~1",
      "Get-Content C:\\Users\\me\\CODEDE~1\\runner\\runner.json",
      "sqlite3 C:\\Users\\me\\CODEDE~1\\codeden.db .dump",
      "strings C:\\Users\\me\\CODEDE~1\\codeden.db-wal",
      "rg findings C:\\Users\\me\\CODEDE~1\\codeden.db",
      "rg findings C:\\Users\\me\\CODEDE~1",
      "findstr findings C:\\Users\\me\\CODEDE~1\\codeden.db",
      "Copy-Item C:\\Users\\me\\CODEDE~1\\codeden.db C:\\Temp\\db",
      "cd C:\\Users\\me\\CODEDE~1; Get-Content codeden.db",
      "git -C C:\\Users\\me\\CODEDE~1 status",
      // A trailing dot or space on a folder is the folder on Windows, too.
      "Get-Content C:\\Users\\me\\.codeden.\\codeden.db",
      'Get-Content "C:\\Users\\me\\.codeden \\settings.json"',
      // The database file itself by its short name, in the folder spelled out.
      "Get-Content C:\\Users\\me\\.codeden\\CODEDE~1.DB",
    ]) {
      expect(full.gate("PowerShell", { command }), `full: ${command}`).toMatchObject({
        ask: true,
      });
      expect(classifyCommand(command, win), `classifier: ${command}`).toMatchObject({
        risky: true,
        codeden: true,
      });
    }
    for (const file_path of [
      "C:\\Users\\me\\CODEDE~1\\codeden.db",
      "C:\\Users\\me\\CODEDE~1\\codeden.db.owner",
      "C:\\Users\\me\\CODEDE~1\\runner\\RUNNER~1.JSO",
      "C:\\Users\\me\\.codeden.\\codeden.db",
    ]) {
      expect(full.gate("Read", { file_path }), file_path).toMatchObject({ ask: true });
      expect(classifyRead(file_path, win), file_path).toMatchObject({ codeden: true });
      expect(readOnly.denial("Read", { file_path }), file_path).toMatch(/off limits/);
    }
    expect(
      readOnly.denial("PowerShell", {
        command: "Get-Content C:\\Users\\me\\CODEDE~1\\codeden.db",
      }),
    ).toMatch(/off limits/);
    // A sibling worktree named by the short home is still the #50 allowance at Full (and
    // still asks at Auto); the session's own worktree there stays free at both.
    const sibling = "Get-Content C:\\Users\\me\\CODEDE~1\\wt\\repo\\zzz999\\src\\a.ts";
    expect(full.gate("PowerShell", { command: sibling })).toMatchObject({ ask: false });
    expect(auto.gate("PowerShell", { command: sibling })).toMatchObject({ ask: true });
    const own = "Get-Content C:\\Users\\me\\CODEDE~1\\wt\\repo\\abc123\\src\\a.ts";
    expect(full.gate("PowerShell", { command: own })).toMatchObject({ ask: false });
    expect(auto.gate("PowerShell", { command: own })).toMatchObject({ ask: false });
    expect(
      full.gate("Read", { file_path: "C:\\Users\\me\\CODEDE~1\\wt\\repo\\abc123\\src\\a.ts" }),
    ).toMatchObject({ ask: false });
  });

  it("environment variables with a trailing dot or space still expand to the home (#94 review)", () => {
    const full = new ClaudePolicy("full", win);
    const readOnly = new ClaudePolicy("read_only", win);
    // The variable's lookahead used to require a separator right after it, so a trailing
    // dot or space (`$env:CODEDEN_HOME.\codeden.db`) left it unexpanded and the path read
    // as an ordinary relative one. On Windows the dot/space is stripped from the folder.
    for (const command of [
      'Get-Content "$env:CODEDEN_HOME.\\codeden.db"',
      'Get-Content "%CODEDEN_HOME%.\\codeden.db"',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell variable, not a template
      "Get-Content ${env:CODEDEN_HOME}.\\codeden.db",
      'Get-Content "$env:CODEDEN_HOME \\codeden.db"',
      'Get-Content "%USERPROFILE%.\\.codeden\\codeden.db"',
      'Get-Content "$env:USERPROFILE.\\.codeden\\codeden.db"',
      'Get-Content "$HOME.\\.codeden\\codeden.db"',
      "type %CODEDEN_HOME%.\\settings.json",
      "Get-Content $env:CODEDEN_HOME.\\logs\\server.log",
      "sqlite3 $env:CODEDEN_HOME.\\codeden.db .dump",
      "cp $env:CODEDEN_HOME.\\codeden.db-wal C:\\Temp\\db",
      'Get-Content "~.\\.codeden\\codeden.db"',
    ]) {
      expect(full.gate("PowerShell", { command }), `full: ${command}`).toMatchObject({ ask: true });
      expect(classifyCommand(command, win), `classifier: ${command}`).toMatchObject({
        risky: true,
        codeden: true,
      });
    }
    expect(
      readOnly.denial("PowerShell", {
        command: 'Get-Content "$env:CODEDEN_HOME.\\codeden.db"',
      }),
    ).toMatch(/off limits/);
    // The plain spellings still work as before, and a sibling through the dotted variable
    // is the usual #50 allowance at Full.
    expect(
      full.gate("PowerShell", {
        command: 'Get-Content "$env:CODEDEN_HOME.\\wt\\repo\\zzz999\\src\\a.ts"',
      }),
    ).toMatchObject({ ask: false });
  });

  it("a working directory spelled as the home itself opens nothing (#94 review)", () => {
    // `ownFolders` pairs `insideLike` with `samePath`: a cwd spelled by its short name or
    // with a trailing dot counted as a folder below the home, exempting the whole home.
    for (const cwd of [
      "C:\\Users\\me\\CODEDE~1",
      "C:\\Users\\me\\.codeden.",
      "C:\\Users\\me\\.codeden",
    ]) {
      const ctx: RiskContext = { ...win, cwd };
      expect(classifyRead("C:\\Users\\me\\.codeden\\codeden.db", ctx), cwd).toMatchObject({
        codeden: true,
      });
      expect(
        new ClaudePolicy("full", ctx).gate("Read", {
          file_path: "C:\\Users\\me\\.codeden\\codeden.db",
        }),
        cwd,
      ).toMatchObject({ ask: true });
    }
  });

  it("a session whose model may train gets no sibling-worktree allowance (#94, #10)", () => {
    const mayTrain: RiskContext = { ...posix, modelMayTrain: true };
    const full = new ClaudePolicy("full", mayTrain);
    // Another session's worktree: asks at Full, like at Auto, however it is reached.
    for (const command of [
      "cat /home/me/.codeden/wt/repo/zzz999/src/a.ts",
      "git -C /home/me/.codeden/wt/repo/zzz999 status",
      "git -C /home/me/.codeden/wt/repo/zzz999 log --oneline -3",
      "rg token /home/me/.codeden/wt/repo/zzz999",
      "cd /home/me/.codeden/wt/repo/zzz999 && pnpm test",
    ]) {
      expect(full.gate("Bash", { command }), `full may-train: ${command}`).toMatchObject({
        ask: true,
      });
    }
    expect(
      full.gate("Read", { file_path: "/home/me/.codeden/wt/repo/zzz999/src/a.ts" }),
    ).toMatchObject({ ask: true });
    expect(classifyRead("/home/me/.codeden/wt/repo/zzz999/src/a.ts", mayTrain)).toMatchObject({
      codeden: true,
    });
    expect(
      classifyRead("/home/me/.codeden/wt/repo/zzz999/src/a.ts", mayTrain).risky &&
        (
          classifyRead("/home/me/.codeden/wt/repo/zzz999/src/a.ts", mayTrain) as {
            fullAllows?: true;
          }
        ).fullAllows,
    ).toBeUndefined();
    const fullWin = new ClaudePolicy("full", { ...win, modelMayTrain: true });
    expect(
      fullWin.gate("PowerShell", {
        command: "Get-Content C:\\Users\\me\\CODEDE~1\\wt\\repo\\zzz999\\src\\a.ts",
      }),
    ).toMatchObject({ ask: true });
    // Its own workspace stays free, and the database still asks.
    expect(full.gate("Bash", { command: "cat src/a.ts" })).toMatchObject({ ask: false });
    expect(
      full.gate("Read", { file_path: "/home/me/.codeden/wt/repo/abc123/src/a.ts" }),
    ).toMatchObject({ ask: false });
    expect(full.gate("Bash", { command: "cat ~/.codeden/codeden.db" })).toMatchObject({
      ask: true,
    });
    // Without the label, the #50 allowance is unchanged.
    const plain = new ClaudePolicy("full", posix);
    expect(
      plain.gate("Bash", { command: "cat /home/me/.codeden/wt/repo/zzz999/src/a.ts" }),
    ).toMatchObject({ ask: false });
    // Rechecked at decision time (#94 review): a live model switch — the owner opting in
    // (#81) so the session can move to a may-train model mid-session — flips the gate at
    // once, and switching back to a safe model restores the allowance.
    plain.setModelMayTrain(true);
    expect(
      plain.gate("Bash", { command: "cat /home/me/.codeden/wt/repo/zzz999/src/a.ts" }),
    ).toMatchObject({ ask: true });
    expect(plain.gate("Bash", { command: "cat src/a.ts" })).toMatchObject({ ask: false });
    plain.setModelMayTrain(false);
    expect(
      plain.gate("Bash", { command: "cat /home/me/.codeden/wt/repo/zzz999/src/a.ts" }),
    ).toMatchObject({ ask: false });
  });
});
