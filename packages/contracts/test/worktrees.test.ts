import { describe, expect, it } from "vitest";
import {
  configuredWorktreesProblem,
  firstLinkedComponent,
  RunnerCommand,
  resolveWorktreesDir,
  SessionOptions,
  Settings,
  worktreeLinkMessage,
} from "../src";

const win = { platform: "win32" } as const;

describe("resolveWorktreesDir (#172)", () => {
  it("defaults to <home>/wt with a single root", () => {
    const r = resolveWorktreesDir({ home: "C:\\Users\\me\\.codeden", env: "", ...win });
    expect(r).toEqual({
      dir: "C:\\Users\\me\\.codeden\\wt",
      source: "default",
      roots: ["C:\\Users\\me\\.codeden\\wt"],
    });
  });

  it("the setting wins over the default, the env over the setting", () => {
    const home = "C:\\Users\\me\\.codeden";
    const bySetting = resolveWorktreesDir({
      home,
      setting: "D:\\DevDrive\\codeden-wt",
      env: "",
      ...win,
    });
    expect(bySetting.source).toBe("setting");
    expect(bySetting.dir).toBe("D:\\DevDrive\\codeden-wt");
    expect(bySetting.roots).toEqual(["C:\\Users\\me\\.codeden\\wt", "D:\\DevDrive\\codeden-wt"]);

    const byEnv = resolveWorktreesDir({
      home,
      setting: "D:\\DevDrive\\codeden-wt",
      env: "E:\\wt",
      ...win,
    });
    expect(byEnv.source).toBe("env");
    expect(byEnv.dir).toBe("E:\\wt");
    expect(byEnv.roots).toEqual(["C:\\Users\\me\\.codeden\\wt", "E:\\wt"]);
  });

  it("dedupes the configured folder against the legacy one case-insensitively on Windows", () => {
    const r = resolveWorktreesDir({
      home: "C:\\Users\\me\\.codeden",
      setting: "c:\\users\\me\\.codeden\\WT\\",
      env: "",
      ...win,
    });
    expect(r.roots).toHaveLength(1);
    expect(r.roots[0]?.toLowerCase()).toBe("c:\\users\\me\\.codeden\\wt");
  });

  it("Settings.worktrees.directory defaults to null and round-trips", () => {
    expect(Settings.parse({}).worktrees.directory).toBeNull();
    const parsed = Settings.parse({ worktrees: { directory: "D:\\DevDrive\\codeden-wt" } });
    expect(parsed.worktrees.directory).toBe("D:\\DevDrive\\codeden-wt");
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(Settings.parse({ worktrees: { directory: null } }).worktrees.directory).toBeNull();
  });

  it("Settings.worktrees.installCache is on by default and round-trips", () => {
    expect(Settings.parse({}).worktrees.installCache).toEqual({
      enabled: true,
      maxEntries: 8,
      maxGiB: 20,
    });
    const parsed = Settings.parse({
      worktrees: { installCache: { enabled: false, maxEntries: 2, maxGiB: 5 } },
    });
    expect(parsed.worktrees.installCache).toEqual({ enabled: false, maxEntries: 2, maxGiB: 5 });
    expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("SessionOptions.codedenWorktreeRoots round-trips and is omitted by default", () => {
    const base = { sessionId: "s1", role: "agent", cwd: "D:\\wt\\p\\s1", autonomy: "full" };
    expect(SessionOptions.parse(base).codedenWorktreeRoots).toBeUndefined();
    const parsed = SessionOptions.parse({
      ...base,
      codedenWorktreeRoots: ["C:\\Users\\me\\.codeden\\wt", "D:\\wt"],
    });
    expect(parsed.codedenWorktreeRoots).toEqual(["C:\\Users\\me\\.codeden\\wt", "D:\\wt"]);
    expect(SessionOptions.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(SessionOptions.safeParse({ ...base, codedenWorktreeRoots: [""] }).success).toBe(false);
  });

  it("runner.configure worktreeRoots and workspace.move round-trip", () => {
    const configure = RunnerCommand.parse({
      name: "runner.configure",
      mcpUpstreamUrl: null,
      worktreeRoots: ["C:\\.codeden\\wt", "D:\\wt"],
      installCache: { enabled: false, maxEntries: 3, maxGiB: 10 },
    });
    expect(configure).toMatchObject({
      name: "runner.configure",
      worktreeRoots: ["C:\\.codeden\\wt", "D:\\wt"],
      installCache: { enabled: false, maxEntries: 3, maxGiB: 10 },
    });
    expect(
      RunnerCommand.parse({
        name: "workspace.move",
        repoPath: "C:\\repo",
        from: "C:\\.codeden\\wt\\p\\s1",
        to: "D:\\wt\\p\\s1",
      }),
    ).toMatchObject({ name: "workspace.move", to: "D:\\wt\\p\\s1" });
  });
});

describe("configuredWorktreesProblem (#172)", () => {
  const home = "C:\\Users\\me\\.codeden";
  it("accepts a folder on another drive and the legacy folder itself", () => {
    expect(configuredWorktreesProblem("D:\\DevDrive\\wt", home, "win32")).toBeNull();
    expect(configuredWorktreesProblem("C:\\Users\\me\\.codeden\\wt", home, "win32")).toBeNull();
    expect(configuredWorktreesProblem("/mnt/dev/wt", "/home/me/.codeden", "linux")).toBeNull();
  });
  it("rejects relative, root, home and inside-home folders with reasons", () => {
    expect(configuredWorktreesProblem("relative\\wt", home, "win32")).toMatch(/absolute/);
    expect(configuredWorktreesProblem("D:\\", home, "win32")).toMatch(/root/);
    expect(configuredWorktreesProblem(home, home, "win32")).toMatch(/home folder/);
    expect(configuredWorktreesProblem(`${home}\\elsewhere`, home, "win32")).toMatch(/inside/);
  });
});

describe("firstLinkedComponent (#172)", () => {
  it("finds the shallowest link and skips components shared with the home", () => {
    // A macOS-style /var link above both home and root is consistent, not a junction.
    const isLink = (prefix: string) => prefix === "/var" || prefix === "/home/me/link";
    expect(
      firstLinkedComponent("/var/folders/x/wt", isLink, "linux", "/var/folders/x/.codeden"),
    ).toBeNull();
    expect(firstLinkedComponent("/home/me/link/wt", isLink, "linux", "/home/me/.codeden")).toBe(
      "/home/me/link",
    );
    expect(worktreeLinkMessage("/home/me/link")).toMatch(/folder link/);
    expect(worktreeLinkMessage("/home/me/link")).toMatch(/CODEDEN_WORKTREES/);
  });
});
