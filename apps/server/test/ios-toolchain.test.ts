import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "../src/services/exec";
import { type IosProjectRef, IosToolchain } from "../src/services/toolchains/ios";

/** Fake CLIs: a map from "command args" to a result (commands match by file name). */
function fakeExec(table: Record<string, Partial<ExecResult>>, calls: string[] = []): Exec {
  return async (command, args) => {
    const key = [basename(command), ...args].join(" ");
    calls.push(key);
    const hit = table[key];
    if (!hit)
      return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
    return {
      code: 0,
      stdout: "",
      stderr: "",
      notFound: false,
      timedOut: false,
      path: `/bin/${command}`,
      ...hit,
    };
  };
}

const XCODE = "xcodebuild -version";
const SWIFT = "swift --version";
const WSL_LIST = "wsl.exe -l -q";
const wsl = (command: string) => `wsl.exe -e sh -c ${command}`;
const WSL_SWIFT = wsl("command -v swift >/dev/null 2>&1 && swift --version");
const WSL_XTOOL = wsl("command -v xtool >/dev/null 2>&1 && xtool --version");
const WSL_SOURCEKIT = wsl("command -v sourcekit-lsp >/dev/null 2>&1 && sourcekit-lsp --version");
const WSL_LLDB = wsl("command -v lldb >/dev/null 2>&1 && lldb --version");
const WSL_SDK = "wsl.exe -e swift sdk list";
const WSL_SIMULATOR = wsl(
  'for t in x86sim simbox; do command -v "$t" >/dev/null 2>&1 && "$t" --version 2>&1 | head -n1; done; true',
);

const XCODE_27 = { stdout: "Xcode 27.1\nBuild version 27A123" };
const SWIFT_64 = { stdout: "Apple Swift version 6.4.4 (swiftlang-6.4.4.1)\nTarget: arm64" };
const CLT_ERROR = {
  code: 1,
  stderr:
    "xcode-select: error: tool 'xcodebuild' requires Xcode, but active developer directory '/Library/Developer/CommandLineTools' is a command line tools instance",
};
// `wsl -l -q` is UTF-16LE: decoded as UTF-8, each character is followed by a NUL.
const WSL_UBUNTU = { stdout: "U\u0000b\u0000u\u0000n\u0000t\u0000u\u0000\r\u0000\n\u0000" };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp project folder with the given marker entries (files, or dirs when they end in /). */
function projectDir(entries: string[]): IosProjectRef {
  const dir = mkdtempSync(join(tmpdir(), "codeden-ios-"));
  dirs.push(dir);
  for (const entry of entries) {
    if (entry.endsWith("/")) mkdirSync(join(dir, entry.slice(0, -1)));
    else writeFileSync(join(dir, entry), "marker\n");
  }
  return { id: "p1", name: "App", path: dir };
}

function tool(
  table: Record<string, Partial<ExecResult>>,
  opts: { platform?: NodeJS.Platform; calls?: string[] } = {},
) {
  return new IosToolchain({
    exec: fakeExec(table, opts.calls),
    platform: opts.platform ?? "win32",
    now: () => 1_000,
  });
}

describe("iOS toolchain detection", () => {
  it("reads a Mac with Xcode, signing identities and resource tools", async () => {
    const report = await tool(
      {
        [XCODE]: XCODE_27,
        [SWIFT]: SWIFT_64,
        "lldb --version": { stdout: "lldb version 21.0.0" },
        "usbmuxd --help": { stdout: "Usage: usbmuxd [OPTIONS]" },
        "xcrun -f ibtool": { stdout: "/Applications/Xcode.app/ibtool" },
        "xcrun -f actool": { stdout: "/Applications/Xcode.app/actool" },
        "xcrun -f xctrace": { stdout: "/Applications/Xcode.app/xctrace" },
        "security find-identity -v -p codesigning": {
          stdout: '  1) 8A1B "Apple Development: Ada Lovelace (TEAM123)"\n',
        },
      },
      { platform: "darwin" },
    ).detect([projectDir(["Package.swift", "App.xcodeproj/", "App.entitlements"])]);

    expect(report.iosBuild).toBe("xcode");
    expect(report.reasons).toEqual([]);
    expect(report.tools.signing.identities).toEqual(["Apple Development: Ada Lovelace (TEAM123)"]);
    const stage = (id: string) => report.stages.find((s) => s.id === id);
    expect(stage("toolchain")?.state).toBe("ready");
    expect(stage("project")?.state).toBe("ready");
    expect(stage("build")?.state).toBe("external");
    expect(stage("test")?.state).toBe("external");
    expect(stage("simulator")?.state).toBe("external");
    expect(stage("signing")?.state).toBe("external");
    expect(stage("resources")?.state).toBe("external");
    expect(stage("profiling")?.state).toBe("external");
    expect(stage("debugging")?.state).toBe("planned");
    expect(report.projects[0]).toMatchObject({
      packageSwift: true,
      xcodeproj: ["App.xcodeproj"],
      entitlements: ["App.entitlements"],
    });
    expect(report.cached).toBe(false);
    expect(report.checkedAt).toBe(1_000);
  });

  it("names Command Line Tools as the Xcode gap", async () => {
    const report = await tool(
      { [XCODE]: CLT_ERROR, [SWIFT]: SWIFT_64 },
      {
        platform: "darwin",
      },
    ).detect([]);
    expect(report.iosBuild).toBe("swift-only");
    expect(report.tools.xcode.state).toBe("command-line-tools");
    expect(report.reasons.map((r) => r.code)).toEqual([
      "xcode-command-line-tools",
      "xtool-missing",
    ]);
    expect(report.stages.find((s) => s.id === "archive")?.state).toBe("missing");
    expect(report.stages.find((s) => s.id === "profiling")?.state).toBe("missing");
  });

  it("finds the toolchain inside WSL on Windows, stage by stage", async () => {
    const calls: string[] = [];
    const report = await tool(
      {
        [WSL_LIST]: WSL_UBUNTU,
        [WSL_SWIFT]: { stdout: "Swift version 6.4.4 (swift-6.4.4-RELEASE)" },
        [WSL_XTOOL]: { stdout: "xtool 1.25.1" },
        [WSL_SDK]: { stdout: "darwin\n" },
        [WSL_SOURCEKIT]: { stdout: "SourceKit-LSP" },
        [WSL_LLDB]: { stdout: "lldb version 21.0.0" },
        [WSL_SIMULATOR]: { stdout: "x86sim 0.17.0\n" },
        "usbipd --version": { stdout: "4.0.0" },
      },
      { calls },
    ).detect([]);

    expect(report.iosBuild).toBe("xtool");
    expect(report.tools.sdk).toEqual({ found: true, version: "darwin", source: "wsl" });
    expect(report.tools.simulator).toMatchObject({ found: true, source: "wsl" });
    expect(report.tools.usbipd.found).toBe(true);
    expect(report.reasons.map((r) => r.code)).toEqual(["not-macos", "tools-only-in-wsl"]);
    expect(calls).not.toContain(XCODE);

    const stages = Object.fromEntries(report.stages.map((s) => [s.id, s]));
    expect(stages.toolchain?.state).toBe("ready");
    expect(stages.build?.state).toBe("external");
    expect(stages.test?.state).toBe("partial");
    expect(stages.simulator?.state).toBe("external");
    expect(stages.device?.state).toBe("external");
    expect(stages.signing?.state).toBe("external");
    expect(stages.debugging?.state).toBe("planned");
    expect(stages.diagnostics?.state).toBe("planned");
    expect(stages.resources?.state).toBe("planned");
    expect(stages.archive?.state).toBe("unavailable");
    expect(stages.archive?.reasons.map((r) => r.code)).toEqual(["not-macos"]);
    expect(stages.profiling?.state).toBe("unavailable");
    expect(stages.distribute?.state).toBe("external");
    expect(stages.ci?.state).toBe("external");
  });

  it("reports xtool without its SDK as a build blocker", async () => {
    const report = await tool(
      { [WSL_LIST]: WSL_UBUNTU, [WSL_XTOOL]: { stdout: "xtool 1.25.1" } },
      { platform: "win32" },
    ).detect([]);
    expect(report.iosBuild).toBe("xtool");
    expect(report.reasons.map((r) => r.code)).toContain("sdk-missing");
    expect(report.stages.find((s) => s.id === "build")?.state).toBe("missing");
  });

  it("is unavailable without WSL, Swift or xtool, and says why", async () => {
    const report = await tool({}).detect([]);
    expect(report.iosBuild).toBe("unavailable");
    expect(report.reasons.map((r) => r.code)).toEqual([
      "not-macos",
      "swift-missing",
      "xtool-missing",
      "wsl-missing",
    ]);
    expect(report.stages.find((s) => s.id === "toolchain")?.state).toBe("missing");
    expect(report.stages.find((s) => s.id === "device")?.reasons.map((r) => r.code)).toEqual([
      "xtool-missing",
      "usbipd-missing",
    ]);
  });

  it("caches the host probes until a refresh is asked for", async () => {
    const calls: string[] = [];
    const detection = tool(
      { [XCODE]: XCODE_27, [SWIFT]: SWIFT_64 },
      {
        platform: "darwin",
        calls,
      },
    );
    expect((await detection.detect([])).cached).toBe(false);
    expect((await detection.detect([])).cached).toBe(true);
    expect(calls.filter((c) => c === XCODE)).toHaveLength(1);
    expect((await detection.detect([], { refresh: true })).cached).toBe(false);
    expect(calls.filter((c) => c === XCODE)).toHaveLength(2);
  });
});
