import { describe, expect, it } from "vitest";
import {
  firstOutputLine,
  IosToolchainReport,
  IosToolchainResponse,
  parseSigningIdentities,
  parseSwiftSdks,
  parseSwiftVersion,
  parseWslDistros,
  parseXcodeVersion,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const absent = { found: false, version: null, source: null };

describe("iOS toolchain contracts", () => {
  it("parses xcodebuild and swift version output", () => {
    expect(parseXcodeVersion("Xcode 27.1\nBuild version 27A123")).toBe("27.1");
    expect(parseXcodeVersion("Xcode 27.0 beta 2\nBuild version 27A1")).toBe("27.0 beta 2");
    expect(parseXcodeVersion("xcode-select: error: tool 'xcodebuild' requires Xcode")).toBeNull();
    expect(parseSwiftVersion("Swift version 6.4.4 (swift-6.4.4-RELEASE)\nTarget: x86_64")).toBe(
      "6.4.4",
    );
    expect(
      parseSwiftVersion("swift-driver version: 1.115.1 Apple Swift version 6.4 (swiftlang-6.4)"),
    ).toBe("6.4");
    expect(parseSwiftVersion("no version here")).toBeNull();
  });

  it("reads wsl -l -q output, UTF-16LE decoded as UTF-8 included", () => {
    // What `wsl -l -q` bytes look like once decoded as UTF-8: every char followed by a NUL.
    const utf16ish = "U\u0000b\u0000u\u0000n\u0000t\u0000u\u0000\r\u0000\n\u0000";
    expect(parseWslDistros(utf16ish)).toEqual(["Ubuntu"]);
    expect(parseWslDistros("Ubuntu-24.04\r\nDebian\r\n\r\n")).toEqual(["Ubuntu-24.04", "Debian"]);
    expect(parseWslDistros("")).toEqual([]);
  });

  it("reads the darwin SDK and keychain identities", () => {
    expect(parseSwiftSdks("darwin\n")).toEqual(["darwin"]);
    expect(parseSwiftSdks("darwin-arm64\n")).toEqual(["darwin-arm64"]);
    expect(parseSwiftSdks("")).toEqual([]);
    const security = [
      '  1) 8A1B2C "Apple Development: Ada Lovelace (TEAM123)"',
      '  2) 9D8E7F "Developer ID Application: Example Corp (TEAM456)"',
      "     2 valid identities found",
    ].join("\n");
    expect(parseSigningIdentities(security)).toEqual([
      "Apple Development: Ada Lovelace (TEAM123)",
      "Developer ID Application: Example Corp (TEAM456)",
    ]);
    expect(parseSigningIdentities("     0 valid identities found")).toEqual([]);
  });

  it("keeps the first output line as printed, for tools with no stable format", () => {
    expect(firstOutputLine("\n  xtool 1.25.1  \nmore")).toBe("xtool 1.25.1");
    expect(firstOutputLine("X\u0000T\u0000O\u0000O\u0000L\u0000")).toBe("XTOOL");
    expect(firstOutputLine("\r\n\n")).toBeNull();
  });

  it("round-trips a report and its response", () => {
    const report = {
      platform: "win32",
      iosBuild: "xtool" as const,
      reasons: [
        { code: "not-macos" as const, detail: "xcodebuild and the Simulator run only on macOS" },
        { code: "tools-only-in-wsl" as const, detail: "found in WSL (Ubuntu), not natively" },
      ],
      stages: [
        {
          id: "build" as const,
          state: "external" as const,
          reasons: [{ code: "external-tool" as const, detail: "xtool builds with the darwin SDK" }],
        },
        { id: "archive" as const, state: "unavailable" as const, reasons: [] },
      ],
      tools: {
        xcode: { state: "not-found" as const, version: null, detail: null },
        swift: { found: true, version: "6.4.4", source: "wsl" as const },
        xtool: { found: true, version: "xtool 1.25.1", source: "wsl" as const },
        sdk: { found: true, version: "darwin", source: "wsl" as const },
        sourcekitLsp: absent,
        lldb: absent,
        simulator: { found: true, version: "x86sim 0.17.0", source: "wsl" as const },
        usbmuxd: absent,
        usbipd: { found: true, version: "4.0.0", source: "native" as const },
        instruments: absent,
        signing: { identities: [], source: "xtool" as const },
        resources: { ibtool: false, actool: false },
        wsl: { found: true, distros: ["Ubuntu"], detail: null },
      },
      projects: [
        {
          projectId: "p1",
          projectName: "App",
          dir: "/work/app",
          packageSwift: true,
          xcodeproj: [],
          xcworkspace: [],
          infoPlist: [],
          entitlements: [],
        },
      ],
      checkedAt: 1_000,
      cached: false,
    };
    expect(roundTrip(IosToolchainReport, report)).toEqual(report);
    expect(roundTrip(IosToolchainResponse, { report }).report.iosBuild).toBe("xtool");
    expect(IosToolchainReport.safeParse({ ...report, iosBuild: "gradle" }).success).toBe(false);
    expect(
      IosToolchainReport.safeParse({
        ...report,
        stages: [{ id: "made-up", state: "ready", reasons: [] }],
      }).success,
    ).toBe(false);
    expect(
      IosToolchainReport.safeParse({
        ...report,
        reasons: [{ code: "made-up", detail: "x" }],
      }).success,
    ).toBe(false);
  });
});
