import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResolvedCommand } from "@codeden/providers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyRollback,
  listInstalled,
  packageRoot,
  pruneInstalled,
  readPointer,
  writePointer,
} from "../src/services/updates/app-dir";
import { installAppVersion } from "../src/services/updates/installer";
import { type SelfUpdateHost, UpdateService } from "../src/services/updates/service";

const REGISTRY = "http://registry.test";
const fakeNpm: ResolvedCommand = {
  kind: "node-script",
  path: process.execPath,
  script: join(import.meta.dirname, "fixtures", "fake-npm-codeden", "npm-cli.mjs"),
};

const tempHome = () => mkdtempSync(join(tmpdir(), "codeden-updates-"));

/** A registry answering `dist-tags` with `latest` (or failing when null). */
const registry = (latest: string | null) => {
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(String(url));
    if (latest === null) throw new Error("getaddrinfo ENOTFOUND registry.test");
    return new Response(JSON.stringify({ latest }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
};

/** Lay out `<home>/app/<version>` like a finished install. */
function fakeInstall(home: string, version: string): void {
  const root = packageRoot(home, version);
  mkdirSync(join(root, "dist", "web"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "codeden", version }));
  for (const f of ["dist/cli.js", "dist/runner.js", "dist/web/index.html"]) {
    writeFileSync(join(root, f), "");
  }
}

const packagedHost = (restart?: SelfUpdateHost["restart"]): SelfUpdateHost => ({
  source: "packaged",
  restart,
  restartCommand: "npx codeden",
  launcherVersion: "0.1.0",
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.FAKE_NPM_FAIL;
  delete process.env.FAKE_NPM_REPORT;
});

describe("one-click self-update (§16)", () => {
  it("installs, points current.json at the new version and hands over", async () => {
    const home = tempHome();
    const restarts: Array<string | null> = [];
    const states: string[] = [];
    const s = new UpdateService({
      home,
      mode: () => "notify",
      registry: REGISTRY,
      fetch: registry("0.2.0").fetch,
      current: "0.1.0",
      host: packagedHost(({ version }) => restarts.push(version)),
      install: async ({ version, onProgress }) => {
        onProgress?.("added 4 packages");
        fakeInstall(home, version);
      },
    });
    s.onChange((status) => states.push(status.state));
    await s.status();
    expect(s.install()).toMatchObject({ state: "installing", canRestart: true });
    await vi.waitFor(() => expect(restarts).toEqual(["0.2.0"]));
    expect(readPointer(home)).toMatchObject({ version: "0.2.0", previous: "0.1.0" });
    expect(s.snapshot()).toMatchObject({ state: "restarting", target: "0.2.0", canRollback: true });
    expect(states).toContain("installing");
    expect(states.at(-1)).toBe("restarting");
    expect(s.snapshot().installed).toEqual([{ version: "0.2.0", current: true, valid: true }]);
  });

  it("reports install failures and refuses to update a source checkout", async () => {
    const home = tempHome();
    const s = new UpdateService({
      home,
      mode: () => "notify",
      registry: REGISTRY,
      current: "0.1.0",
      host: packagedHost(() => {}),
      install: async () => {
        throw new Error("npm install exited with code 1: code E404");
      },
    });
    s.install({ version: "0.2.0" });
    await vi.waitFor(() => expect(s.snapshot().state).toBe("failed"));
    expect(s.snapshot().installError).toContain("E404");
    expect(readPointer(home)).toBeNull();
    const dev = new UpdateService({ home, mode: () => "notify", registry: REGISTRY });
    expect(() => dev.install({ version: "0.2.0" })).toThrow(/running CodeDen from source/);
  });

  it("rolls back to the previous version, or to the launched copy", async () => {
    const home = tempHome();
    fakeInstall(home, "0.2.0");
    fakeInstall(home, "0.3.0");
    writePointer(home, "0.3.0", "0.2.0");
    const restarts: Array<string | null> = [];
    const s = new UpdateService({
      home,
      mode: () => "notify",
      registry: REGISTRY,
      current: "0.3.0",
      host: packagedHost(({ version }) => restarts.push(version)),
    });
    expect(s.snapshot()).toMatchObject({ rollbackTo: "0.2.0", canRollback: true });
    s.rollback();
    await vi.waitFor(() => expect(restarts).toEqual(["0.2.0"]));
    expect(readPointer(home)).toMatchObject({ version: "0.2.0", previous: "0.3.0" });

    writePointer(home, "0.2.0", "0.1.0");
    expect(applyRollback(home, "0.1.0")).toEqual({ next: "0.1.0", pinned: false });
    expect(readPointer(home)).toBeNull();
    expect(applyRollback(home, "0.1.0")).toBeNull();
  });
});

describe("side-by-side installs", () => {
  it("installs with npm into a staging folder, checks the CLI and moves it into place", async () => {
    const home = tempHome();
    const progress: string[] = [];
    await installAppVersion({
      home,
      version: "0.2.0",
      registry: REGISTRY,
      npm: fakeNpm,
      onProgress: (l) => progress.push(l),
    });
    expect(existsSync(join(packageRoot(home, "0.2.0"), "dist", "cli.js"))).toBe(true);
    const calls = readFileSync(join(home, "app", "calls.log"), "utf8")
      .trim()
      .split("\n");
    expect(calls).toHaveLength(1);
    const args = JSON.parse(calls[0] ?? "[]") as string[];
    expect(args).toEqual(
      expect.arrayContaining(["install", "codeden@0.2.0", "--omit=dev", "--no-audit", "--no-fund"]),
    );
    expect(args.slice(-2)).toEqual(["--registry", REGISTRY]);
    expect(progress).toContain("Installed codeden@0.2.0");
    // Already installed: npm is not run again.
    await installAppVersion({ home, version: "0.2.0", npm: fakeNpm });
    expect(
      readFileSync(join(home, "app", "calls.log"), "utf8")
        .trim()
        .split("\n"),
    ).toHaveLength(1);
    expect(listInstalled(home).map((v) => v.version)).toEqual(["0.2.0"]);
  });

  it("forwards only allowlisted parent npm configuration to the installer", async () => {
    const home = tempHome();
    for (const key of Object.keys(process.env)) {
      if (/^npm_config_/i.test(key)) vi.stubEnv(key, undefined);
    }
    vi.stubEnv("npm_config_allow_scripts", "parent-allow-scripts");
    vi.stubEnv("npm_config_cert", "parent-client-cert");
    vi.stubEnv("npm_config_key", "parent-client-key");
    vi.stubEnv("NPM_CONFIG_USERCONFIG", "parent-user-config");
    vi.stubEnv("Npm_Config_Registry", "https://mirror.example/");
    try {
      await installAppVersion({ home, version: "0.2.0", npm: fakeNpm });
      expect(JSON.parse(readFileSync(join(home, "app", "npm-env.json"), "utf8"))).toEqual([
        "NPM_CONFIG_USERCONFIG",
        "Npm_Config_Registry",
        "npm_config_global",
        "npm_config_location",
        "npm_config_progress",
        "npm_config_update_notifier",
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("never passes npm_config_allow_scripts from the parent to the installer's npm", async () => {
    const home = tempHome();
    vi.stubEnv("npm_config_allow_scripts", "parent-allow-scripts");
    try {
      await installAppVersion({ home, version: "0.2.0", npm: fakeNpm });
      const keys = JSON.parse(readFileSync(join(home, "app", "npm-env.json"), "utf8")) as string[];
      expect(keys.map((key) => key.toLowerCase())).not.toContain("npm_config_allow_scripts");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rejects an install whose CLI reports another version and leaves nothing behind", async () => {
    const home = tempHome();
    process.env.FAKE_NPM_REPORT = "0.1.0";
    await expect(installAppVersion({ home, version: "0.2.0", npm: fakeNpm })).rejects.toThrow(
      /reports "0.1.0" instead of 0.2.0/,
    );
    process.env.FAKE_NPM_FAIL = "1";
    await expect(installAppVersion({ home, version: "0.2.1", npm: fakeNpm })).rejects.toThrow(
      /E404/,
    );
    expect(listInstalled(home)).toEqual([]);
    await expect(installAppVersion({ home, version: "../x", npm: fakeNpm })).rejects.toThrow(
      /not a version/,
    );
  });

  it("prunes to the pinned and previous versions plus the running one", () => {
    const home = tempHome();
    for (const v of ["0.1.0", "0.2.0", "0.3.0", "0.4.0"]) fakeInstall(home, v);
    mkdirSync(join(home, "app", ".staging-0.5.0-999999999"));
    writePointer(home, "0.4.0", "0.3.0");
    expect(pruneInstalled(home, ["0.2.0"])).toEqual(["0.1.0"]);
    expect(listInstalled(home).map((v) => v.version)).toEqual(["0.4.0", "0.3.0", "0.2.0"]);
    expect(existsSync(join(home, "app", ".staging-0.5.0-999999999"))).toBe(false);
    expect(listInstalled(home)[0]).toEqual({ version: "0.4.0", current: true, valid: true });
  });
});
