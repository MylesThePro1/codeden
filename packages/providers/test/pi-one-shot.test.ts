import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PiAdapter } from "../src/pi/adapter";

const adapter = new PiAdapter({
  executable: {
    kind: "node-script",
    path: process.execPath,
    script: join(import.meta.dirname, "fixtures", "fake-pi", "pi.mjs"),
  },
});
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pi-one-shot-"));
  vi.stubEnv("FAKE_PI_ARGV", join(dir, "argv.json"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const argv = (): string[] => JSON.parse(readFileSync(join(dir, "argv.json"), "utf8"));

describe("Pi utility model", () => {
  it("answers without tools or a session, on the model asked for", async () => {
    // Longer than a Windows command line, and starting like a flag.
    const prompt = `--help ${"x".repeat(50_000)}`;
    const text = await adapter
      .utilityModel()
      .runOneShot({ prompt, system: "Reply in JSON", model: "opencode-go/some-free" });
    expect(text).toBe(`echo: ${prompt}`);
    expect(argv()).toEqual(
      expect.arrayContaining(["--no-session", "--no-tools", "--no-mcp", "--no-extensions"]),
    );
    expect(argv().slice(-6)).toEqual([
      "--provider",
      "opencode-go",
      "--model",
      "some-free",
      "--system-prompt",
      "Reply in JSON",
    ]);
  });

  it("leaves the model to Pi's own config when none is named", async () => {
    await adapter.utilityModel().runOneShot({ prompt: "hi", model: "default" });
    expect(argv()).not.toContain("--model");
  });

  it("reports Pi's own error", async () => {
    vi.stubEnv("FAKE_PI_PRINT", "fail");
    await expect(adapter.utilityModel().runOneShot({ prompt: "hi" })).rejects.toThrow(
      "400: no such model",
    );
  });

  it("gives up after the timeout", async () => {
    vi.stubEnv("FAKE_PI_PRINT", "hang");
    await expect(
      adapter.utilityModel().runOneShot({ prompt: "hi", timeoutMs: 300 }),
    ).rejects.toThrow("timed out");
  });
});
