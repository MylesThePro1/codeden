import { describe, expect, it } from "vitest";
import {
  AppPointer,
  CliUpdateRequest,
  CliUpdateStatus,
  compareVersions,
  defaultSettings,
  isNewerVersion,
  ReleaseNotes,
  releaseRange,
  ServerToClientMessage,
  Settings,
  UpdateInstallRequest,
  UpdateStatus,
} from "../src";

const sampleUpdateStatus: UpdateStatus = {
  current: "0.1.0",
  latest: "0.2.0",
  updateAvailable: true,
  enabled: true,
  mode: "notify",
  checkedAt: "2026-11-07T10:00:00.000Z",
  error: null,
  command: "npm i -g codeden@latest",
  source: "packaged",
  state: "installing",
  target: "0.2.0",
  progress: "added 3 packages in 2s",
  installError: null,
  canRestart: true,
  restartCommand: "npx codeden",
  installed: [{ version: "0.2.0", current: false, valid: true }],
  rollbackTo: null,
  canRollback: false,
  warning: null,
};

describe("update check", () => {
  it("round-trips provider updates and refuses arbitrary tools or commands", () => {
    const request = {
      id: "codex",
      current: "0.160.1",
      executablePath: "/opt/bin/codex",
      latest: "0.177.4",
    };
    const tool = {
      ...request,
      label: "Codex",
      updateAvailable: true,
      command: "codex update",
      error: null,
    };
    const status = { enabled: true, checkedAt: "2026-12-13T00:00:00Z", tools: [tool] };
    expect(CliUpdateStatus.parse(JSON.parse(JSON.stringify(status)))).toEqual(status);
    expect(CliUpdateRequest.parse(JSON.parse(JSON.stringify(request)))).toEqual(request);
    expect(CliUpdateRequest.safeParse({ ...request, id: "bash" }).success).toBe(false);
    expect(CliUpdateRequest.safeParse({ ...request, command: "anything" }).success).toBe(false);
  });

  it("compares versions", () => {
    expect(isNewerVersion("0.2.0", "0.1.0")).toBe(true);
    expect(isNewerVersion("0.1.10", "0.1.9")).toBe(true);
    expect(isNewerVersion("1.0.0", "0.9.9")).toBe(true);
    expect(isNewerVersion("0.1.0", "0.1.0")).toBe(false);
    expect(isNewerVersion("0.1.0", "0.2.0")).toBe(false);
    expect(isNewerVersion("0.1.0", "0.1.0-beta.1")).toBe(true);
    expect(isNewerVersion("0.1.0-beta.1", "0.1.0")).toBe(false);
    expect(isNewerVersion("v0.3.0", "0.2.0")).toBe(true);
    expect(isNewerVersion("0.1.1-test", "0.1.0")).toBe(true);
  });

  it("orders fork mine builds above the plain release of the same base", () => {
    // Any mine.N build is newer than the plain official build of its base, so a fork
    // install is never offered the official build as an update.
    expect(compareVersions("0.13.2-mine.1", "0.13.2")).toBeGreaterThan(0);
    expect(isNewerVersion("0.13.2-mine.1", "0.13.2")).toBe(true);
    expect(isNewerVersion("0.13.2", "0.13.2-mine.1")).toBe(false);
    expect(compareVersions("0.13.2-mine.2", "0.13.2")).toBeGreaterThan(0);
    expect(isNewerVersion("0.13.2-mine.2", "0.13.2")).toBe(true);
    // Between fork builds the mine number decides; equal or ahead is not an update.
    expect(isNewerVersion("0.13.2-mine.2", "0.13.2-mine.1")).toBe(true);
    expect(isNewerVersion("0.13.2-mine.1", "0.13.2-mine.1")).toBe(false);
    expect(isNewerVersion("0.13.2-mine.1", "0.13.2-mine.2")).toBe(false);
    expect(compareVersions("0.13.2-mine.10", "0.13.2-mine.9")).toBeGreaterThan(0);
    // A newer base still wins over an older-base fork build, plain or mine.
    expect(isNewerVersion("0.13.3-mine.1", "0.13.2-mine.9")).toBe(true);
    expect(isNewerVersion("0.13.3", "0.13.2-mine.9")).toBe(true);
    expect(isNewerVersion("0.13.2-mine.9", "0.13.3")).toBe(false);
    // Mine builds also outrank other prereleases of the same base.
    expect(isNewerVersion("0.13.2-mine.1", "0.13.2-rc.1")).toBe(true);
    expect(isNewerVersion("0.13.2-rc.1", "0.13.2-mine.1")).toBe(false);
  });

  it("orders mine, plain and other prereleases transitively", () => {
    const ordered = [
      "0.13.2-alpha.1",
      "0.13.2-beta.2",
      "0.13.2-rc.1",
      "0.13.2",
      "0.13.2-mine.1",
      "0.13.2-mine.2",
      "0.13.2-mine.10",
      "0.13.3",
    ];
    expect([...ordered].reverse().sort(compareVersions)).toEqual(ordered);
    ordered.forEach((a, i) => {
      expect(compareVersions(a, a)).toBe(0);
      for (const b of ordered.slice(i + 1)) {
        expect(compareVersions(a, b)).toBeLessThan(0);
        expect(compareVersions(b, a)).toBeGreaterThan(0);
      }
    });
  });

  it("selects the releases between the running and offered versions, newest first", () => {
    const entries = [
      "0.13.1",
      "0.13.2",
      "0.13.2-mine.1",
      "0.13.2-mine.2",
      "0.13.3",
      "0.13.3-mine.1",
      "0.14.0",
    ].map((version) => ({ version }));
    const versions = (from: string, to: string) =>
      releaseRange(entries, from, to).map((entry) => entry.version);

    // The running version is left out, the offered one included, mine builds in order.
    expect(versions("0.13.2", "0.13.3-mine.1")).toEqual([
      "0.13.3-mine.1",
      "0.13.3",
      "0.13.2-mine.2",
      "0.13.2-mine.1",
    ]);
    // `mine.N` outranks the plain release of its base, so a fork build sees the next one.
    expect(versions("0.13.2-mine.1", "0.13.2-mine.2")).toEqual(["0.13.2-mine.2"]);
    expect(versions("0.13.2", "0.13.2")).toEqual([]);
    expect(versions("0.13.2", "0.13.2-mine.1")).toEqual(["0.13.2-mine.1"]);
    expect(versions("0.13.1", "0.13.2")).toEqual(["0.13.2"]);
    // Nothing newer than the offered version, even when the running one is older.
    expect(versions("0.13.1", "0.13.1")).toEqual([]);
    // An unknown running version lists everything up to the offered one.
    expect(versions("unknown", "0.13.2")).toEqual(["0.13.2", "0.13.1"]);
  });

  it("orders prerelease identifiers like semver", () => {
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0-rc.1")).toBe(0);
    expect(["0.2.0", "0.10.0", "0.2.0-rc.1", "0.9.1"].sort(compareVersions)).toEqual([
      "0.2.0-rc.1",
      "0.2.0",
      "0.9.1",
      "0.10.0",
    ]);
  });

  it("round-trips the status and its WebSocket message", () => {
    const json = JSON.parse(JSON.stringify(sampleUpdateStatus));
    expect(UpdateStatus.parse(json)).toEqual(sampleUpdateStatus);
    const msg = { type: "update", update: sampleUpdateStatus };
    expect(ServerToClientMessage.parse(JSON.parse(JSON.stringify(msg)))).toEqual(msg);
  });

  it("round-trips requests, notes and current.json", () => {
    expect(UpdateInstallRequest.parse({})).toEqual({});
    expect(UpdateInstallRequest.parse({ version: "0.2.0", restart: false })).toEqual({
      version: "0.2.0",
      restart: false,
    });
    const notes = { version: "0.2.0", body: "## Added", url: "https://example.test/v0.2.0" };
    expect(ReleaseNotes.parse(notes)).toEqual(notes);
    const listed = {
      ...notes,
      releases: [
        { version: "0.2.0", date: "2026-11-20", body: "## Added" },
        { version: "0.1.1", date: null, body: "- Fixed" },
      ],
    };
    expect(ReleaseNotes.parse(JSON.parse(JSON.stringify(listed)))).toEqual(listed);
    const pointer = { version: "0.2.0", previous: "0.1.0", updatedAt: "2026-11-07T10:00:00Z" };
    expect(AppPointer.parse(JSON.parse(JSON.stringify(pointer)))).toEqual(pointer);
    expect(AppPointer.safeParse({ version: "" }).success).toBe(false);
  });

  it("defaults to notify and reads the old check switch", () => {
    expect(defaultSettings().updates).toEqual({ mode: "notify" });
    expect(Settings.parse({ updates: { check: false } }).updates).toEqual({ mode: "off" });
    expect(Settings.parse({ updates: { check: true } }).updates).toEqual({ mode: "notify" });
    expect(Settings.parse({ updates: { mode: "auto" } }).updates).toEqual({ mode: "auto" });
    expect(Settings.safeParse({ updates: { mode: "sometimes" } }).success).toBe(false);
  });
});
