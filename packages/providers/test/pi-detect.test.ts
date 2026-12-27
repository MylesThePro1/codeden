import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectPi, readPiAuth } from "../src/pi/detect";
import type { ResolvedCommand } from "../src/util/exec";

const fakePi: ResolvedCommand = {
  kind: "node-script",
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-pi", "pi.mjs"),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

const auth = (loggedIn: boolean | null) => async () => ({
  loggedIn,
  authMethod: "anthropic",
});

describe("Pi detection", () => {
  it("reports a missing CLI as not installed", async () => {
    const status = await detectPi({ lookup: { version: null, broken: [] } });
    expect(status).toMatchObject({ installed: false, supported: false });
    expect(status.issues[0]).toMatchObject({ code: "not_installed" });
  });

  it("names a copy that is installed but broken, never 'not installed'", async () => {
    const status = await detectPi({
      lookup: {
        version: null,
        broken: [{ path: "C:\\npm\\pi.cmd", reason: "points at a missing package" }],
      },
    });
    expect(status.installed).toBe(false);
    expect(status.broken).toHaveLength(1);
    expect(status.issues[0]).toMatchObject({
      code: "broken_install",
      message: expect.stringContaining("C:\\npm\\pi.cmd"),
    });
  });

  it("refuses a Pi without RPC mode or extensions", async () => {
    vi.stubEnv("FAKE_PI_OLD_HELP", "1");
    const status = await detectPi({ executable: fakePi, auth: auth(true) });
    expect(status).toMatchObject({ installed: true, supported: false });
    expect(status.issues[0]).toMatchObject({ code: "version_unsupported" });
  });

  it("calls a check that timed out 'could not check', never unsupported or not installed", async () => {
    vi.stubEnv("FAKE_PI_SLOW_HELP", "1");
    const lookup = { command: fakePi, version: "1.0.0", broken: [] };
    const slow = await detectPi({ lookup, timeoutMs: 100, auth: auth(true) });
    expect(slow).toMatchObject({ installed: true, version: "1.0.0", incomplete: true });
    expect(slow.issues.map((i) => i.code)).toEqual(["detect_failed"]);

    const unverified = [{ path: "/bin/pi", reason: "did not answer `--version` within 15s" }];
    const wedged = await detectPi({ lookup: { version: null, broken: [], unverified } });
    expect(wedged).toMatchObject({ installed: true, incomplete: true });
    expect(wedged.issues.map((i) => i.code)).toEqual(["detect_failed"]);
  });

  it("says a check that ended without a word couldn't be made", async () => {
    vi.stubEnv("FAKE_PI_SILENT_HELP", "1");
    const lookup = { command: fakePi, version: "1.0.0", broken: [] };
    const status = await detectPi({ lookup, auth: auth(true) });
    expect(status).toMatchObject({ installed: true, incomplete: true });
    expect(status.issues.map((i) => i.code)).toEqual(["detect_failed"]);
  });

  it("reports a signed-in copy", async () => {
    const status = await detectPi({ executable: fakePi, auth: auth(true) });
    expect(status).toMatchObject({
      installed: true,
      supported: true,
      loggedIn: true,
      authMethod: "anthropic",
    });
    expect(status.issues).toEqual([]);
  });

  it("asks for a sign-in when Pi has no credential, and stays unsure otherwise", async () => {
    const out = await detectPi({ executable: fakePi, auth: auth(false) });
    expect(out.loggedIn).toBe(false);
    expect(out.issues[0]).toMatchObject({
      code: "not_logged_in",
      fix: { kind: "login", command: "pi auth login anthropic" },
    });

    const unknown = await detectPi({ executable: fakePi, auth: auth(null) });
    expect(unknown.loggedIn).toBeNull();
    expect(unknown.issues[0]).toMatchObject({ code: "detect_failed" });
  });

  it("reads ready, missing and invalid from `pi auth check`", async () => {
    vi.stubEnv("FAKE_PI_AUTH_EXIT", "0");
    expect(
      await readPiAuth(fakePi, { agentDir: join(import.meta.dirname, "no-such-dir") }),
    ).toMatchObject({ loggedIn: null });
    const dir = join(import.meta.dirname, "fixtures", "fake-pi-agent");
    const ready = await readPiAuth(fakePi, { agentDir: dir });
    expect(ready).toMatchObject({ loggedIn: true, authMethod: "anthropic" });

    vi.stubEnv("FAKE_PI_AUTH_EXIT", "1");
    const missing = await readPiAuth(fakePi, { agentDir: dir });
    expect(missing).toMatchObject({ loggedIn: false, authMethod: "anthropic" });

    // 2 is "invalid", which Pi also says for working environment keys: never "signed out".
    vi.stubEnv("FAKE_PI_AUTH_EXIT", "2");
    const invalid = await readPiAuth(fakePi, { agentDir: dir });
    expect(invalid).toMatchObject({ loggedIn: null, authMethod: "anthropic" });
  });
});
