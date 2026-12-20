import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliUpdateRequest, SetupCheck, SetupStatus } from "@codeden/contracts";
import { describe, expect, it, vi } from "vitest";
import type { Exec } from "../src/services/exec";
import { base } from "../src/services/setup/check-base";
import { npmInstallPrefix } from "../src/services/updates/cli-commands";
import { CliUpdateService } from "../src/services/updates/cli-updates";

const LATEST = "2.4.10";
const request: CliUpdateRequest = {
  id: "opencode",
  executablePath: "/tools/opencode",
  current: "2.4.9",
  latest: LATEST,
};

const NOW = Date.parse("2026-12-16T12:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();

/**
 * The npm registry: the channel's dist-tag, then the package's publish time and scripts.
 * `publishedHoursAgo` null serves metadata that doesn't date the release.
 */
function registry(version: string, publishedHoursAgo: number | null = 72, scripts?: object) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.includes("/-/package/")) return Response.json({ latest: version });
    return Response.json({
      time: publishedHoursAgo === null ? {} : { [version]: hoursAgo(publishedHoursAgo) },
      versions: { [version]: { scripts } },
    });
  });
}

function fixture(
  options: { version?: string; publishedHoursAgo?: number | null; scripts?: object } = {},
) {
  const check: SetupCheck = {
    ...base("opencode"),
    installed: true,
    version: request.current,
    executablePath: request.executablePath,
    durationMs: 0,
    state: "ok",
    message: "Ready",
  };
  const status: SetupStatus = {
    checks: [check, { ...check, id: "git" }, { ...check, id: "codex", installed: false }],
    ready: true,
    setupCompleted: true,
    checkedAt: "2026-12-13T00:00:00Z",
    warnings: [],
  };
  const setup = { status: vi.fn(async () => status), checkTool: vi.fn(async () => check) };
  const enabled = vi.fn(() => true);
  const fetcher = registry(options.version ?? LATEST, options.publishedHoursAgo, options.scripts);
  const exec = vi.fn<Exec>(async () => ({
    stdout: "",
    stderr: "",
    code: 0,
    timedOut: false,
    notFound: false,
    path: request.executablePath,
  }));
  const service = new CliUpdateService({
    setup,
    exec,
    home: "/home/user",
    enabled,
    fetch: fetcher,
    now: () => NOW,
  });
  return { check, status, setup, enabled, fetcher, exec, service };
}

describe("updates to installed provider CLIs", () => {
  it("recognises global npm installs on both platforms without targeting a different copy", () => {
    const prefix = "/opt/node";
    const win = "C:\\User Tools";
    const pkg = "@openai/codex";
    expect(
      npmInstallPrefix(
        `${prefix}/bin/codex`,
        `${prefix}/lib/node_modules/@openai/codex/bin/codex.js`,
        pkg,
        false,
      ),
    ).toBe(prefix);
    expect(
      npmInstallPrefix(
        `${win}\\codex.cmd`,
        `${win}\\node_modules\\@openai\\codex\\bin\\codex.js`,
        pkg,
        true,
      ),
    ).toBe(win);
    expect(npmInstallPrefix("/usr/bin/codex", "/home/me/codex", pkg, false)).toBeNull();
    expect(
      npmInstallPrefix(
        "/app/node_modules/.bin/codex",
        "/app/node_modules/@openai/codex/bin/codex.js",
        pkg,
        false,
      ),
    ).toBeNull();
  });

  it("shares release checks, skips missing tools and never installs in the background", async () => {
    const { enabled, fetcher, service, exec } = fixture();
    enabled.mockReturnValue(false);
    expect((await service.status(true)).enabled).toBe(false);
    await expect(service.install(request)).rejects.toMatchObject({ status: 403 });
    expect(fetcher).not.toHaveBeenCalled();
    enabled.mockReturnValue(true);
    const [result] = await Promise.all([service.status(), service.status()]);
    expect(result.tools).toMatchObject([{ ...request, updateAvailable: true }]);
    // One dist-tag read and one metadata read per tool, shared by both calls.
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "https://registry.npmjs.org/-/package/@opencode%2fcli/dist-tags",
    );
    await service.status(true);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(exec).not.toHaveBeenCalled();
  });

  it("offers a release only once npm has shown it public for 48 hours", async () => {
    const fresh = fixture({ publishedHoursAgo: 47 });
    expect((await fresh.service.status()).tools[0]).toMatchObject({
      latest: null,
      updateAvailable: false,
      command: null,
      error: expect.stringMatching(/48 hours.*1 hour to go/),
    });
    await expect(fresh.service.install(request)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/48 hours/),
    });
    expect(fresh.exec).not.toHaveBeenCalled();

    const aged = fixture({ publishedHoursAgo: 48 });
    expect((await aged.service.status()).tools[0]).toMatchObject({
      latest: request.latest,
      updateAvailable: true,
      error: null,
    });
  });

  it("doesn't offer a release npm can't date", async () => {
    const { service } = fixture({ publishedHoursAgo: null });
    expect((await service.status()).tools[0]).toMatchObject({
      latest: null,
      updateAvailable: false,
      command: null,
      error: expect.stringMatching(/when this release was published/),
    });
  });

  it("runs only a command that names the release it installs", async () => {
    const { check, service } = fixture();
    check.id = "antigravity";
    check.executablePath = "/bin/agy";
    expect((await service.status()).tools[0]).toMatchObject({
      latest: null,
      command: null,
      error: expect.stringMatching(/own updater/),
    });
  });

  it("isolates invalid registry data and rejects stale targets or changed paths", async () => {
    const { check, status, fetcher, service, exec } = fixture();
    status.checks.push({ ...check, id: "claude", version: "0.80.0" });
    fetcher.mockImplementationOnce(async () =>
      Response.json({ latest: "2.4.10 && echo unexpected" }),
    );
    const result = await service.status();
    expect(result.tools[0]).toMatchObject({
      error: expect.any(String),
      command: null,
      updateAvailable: false,
    });
    expect(result.tools[1]?.updateAvailable).toBe(true);
    await expect(service.install({ ...request, latest: "9.0.0" })).rejects.toMatchObject({
      status: 409,
    });
    check.executablePath = "/other/opencode";
    await expect(service.install(request)).rejects.toMatchObject({ status: 409 });
    expect(exec).not.toHaveBeenCalled();
  });

  it("serialises updates, runs the detected copy and verifies the result after re-detection", async () => {
    const { check, exec, service } = fixture();
    const unchanged = service.install(request);
    await expect(service.install(request)).rejects.toMatchObject({ status: 409 });
    await expect(unchanged).rejects.toThrow("Couldn't verify");
    exec.mockImplementationOnce(async () => {
      check.version = request.latest;
      return {
        code: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        notFound: false,
        path: check.executablePath,
      };
    });
    const result = await service.install(request);
    expect(exec).toHaveBeenLastCalledWith(
      request.executablePath,
      ["upgrade", request.latest],
      expect.objectContaining({ cwd: "/home/user" }),
    );
    expect(result.tools[0]).toMatchObject({
      current: request.latest,
      updateAvailable: false,
      command: null,
    });
    await expect(service.install(request)).rejects.toMatchObject({ status: 409 });
    expect(exec).toHaveBeenCalledTimes(2);
  });
});

describe("installing a release with npm", () => {
  /** A global npm install of Codex, laid out as npm does on this platform. */
  function npmCodex(home: string): string {
    if (process.platform === "win32") {
      // npm's Windows layout: <prefix>\codex.cmd beside <prefix>\node_modules.
      const target = join(home, "node_modules", "@openai", "codex", "bin", "codex.js");
      mkdirSync(join(home, "node_modules", "@openai", "codex", "bin"), { recursive: true });
      writeFileSync(target, "#!/usr/bin/env node\n");
      const shim = join(home, "codex.cmd");
      writeFileSync(shim, '"%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
      return shim;
    }
    // npm's Unix layout: <prefix>/bin/codex links into <prefix>/lib/node_modules.
    const target = join(home, "lib", "node_modules", "@openai", "codex", "bin", "codex.js");
    mkdirSync(join(home, "lib", "node_modules", "@openai", "codex", "bin"), { recursive: true });
    writeFileSync(target, "#!/usr/bin/env node\n");
    chmodSync(target, 0o755);
    mkdirSync(join(home, "bin"), { recursive: true });
    const shim = join(home, "bin", "codex");
    symlinkSync(target, shim);
    return shim;
  }

  async function npmFixture(scripts?: object) {
    const home = mkdtempSync(join(tmpdir(), "codeden-cli-updates-"));
    const executablePath = npmCodex(home);
    const check: SetupCheck = {
      ...base("codex"),
      installed: true,
      version: "1.0.0",
      executablePath,
      durationMs: 0,
      state: "ok",
      message: "Ready",
    };
    const setup = {
      status: vi.fn(async () => ({
        checks: [check],
        ready: true,
        setupCompleted: true,
        checkedAt: "2026-12-13T00:00:00Z",
        warnings: [],
      })),
      checkTool: vi.fn(async () => check),
    };
    const exec = vi.fn<Exec>(async () => {
      check.version = "1.1.0";
      return {
        stdout: "",
        stderr: "",
        code: 0,
        timedOut: false,
        notFound: false,
        path: executablePath,
      };
    });
    const service = new CliUpdateService({
      setup,
      exec,
      home,
      enabled: () => true,
      fetch: registry("1.1.0", 72, scripts),
      now: () => NOW,
    });
    return { service, exec, home, executablePath };
  }

  const update = (executablePath: string): CliUpdateRequest => ({
    id: "codex",
    executablePath,
    current: "1.0.0",
    latest: "1.1.0",
  });

  it("skips install scripts when the release declares none", async () => {
    const { service, exec, home, executablePath } = await npmFixture();
    await service.install(update(executablePath));
    expect(exec).toHaveBeenCalledWith(
      "npm",
      ["install", "--global", "--prefix", home, "--ignore-scripts", "@openai/codex@1.1.0"],
      expect.objectContaining({ cwd: home }),
    );
  });

  it("keeps install scripts when the release declares its own", async () => {
    const { service, exec, home, executablePath } = await npmFixture({
      postinstall: "node install.cjs",
    });
    await service.install(update(executablePath));
    expect(exec).toHaveBeenCalledWith(
      "npm",
      ["install", "--global", "--prefix", home, "@openai/codex@1.1.0"],
      expect.objectContaining({ cwd: home }),
    );
  });
});
