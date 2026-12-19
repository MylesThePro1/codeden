import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UpdateProjectDevServerRequest } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServiceError } from "../src/services/errors";
import {
  devServerSuggestion,
  prepareDevServerSave,
  readDevServerSettings,
} from "../src/services/projects/dev-server-settings";
import { removeTree } from "./support/remove-tree";

let dir: string;
const file = () => join(dir, ".codeden", "project.json");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const write = (value: unknown) => {
  mkdirSync(join(dir, ".codeden"), { recursive: true });
  writeFileSync(file(), typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const save = (request: Partial<UpdateProjectDevServerRequest> = {}) =>
  prepareDevServerSave(dir, {
    devServer: { command: "pnpm dev", port: 5173 },
    setup: ["pnpm install"],
    expectedSha256: readDevServerSettings(dir).sha256,
    ...request,
  });

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return (error as ServiceError).code;
  }
  throw new Error("expected a ServiceError");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "coden-dev-server-"));
});

afterEach(async () => {
  await removeTree(dir);
});

describe("reading the dev server settings", () => {
  it("is empty, valid and has no hash when the file is missing", () => {
    expect(readDevServerSettings(dir)).toEqual({
      devServer: null,
      setup: [],
      suggestion: { command: null, setup: [] },
      problems: [],
      valid: true,
      sha256: null,
    });
  });

  it("normalizes a string dev server and keeps the file's problems", () => {
    const text = `${JSON.stringify({
      devServer: "pnpm dev",
      setup: ["pnpm install"],
      checks: ["pnpm test"],
      typo: true,
    })}\n`;
    write(text);
    const settings = readDevServerSettings(dir);
    expect(settings.devServer).toEqual({ command: "pnpm dev" });
    expect(settings.setup).toEqual(["pnpm install"]);
    expect(settings.valid).toBe(true);
    expect(settings.problems.join(" ")).toMatch(/typo: unknown key/);
    expect(settings.sha256).toBe(sha(text));
  });

  it("is invalid, with the file's hash, when the JSON is broken", () => {
    write("{ not json");
    const settings = readDevServerSettings(dir);
    expect(settings.valid).toBe(false);
    expect(settings.devServer).toBeNull();
    expect(settings.problems.join(" ")).toMatch(/not valid JSON/);
    expect(settings.sha256).not.toBeNull();
  });

  it("suggests the dev script and the lockfile's install command", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    writeFileSync(join(dir, "pnpm-lock.yaml"), "");
    expect(devServerSuggestion(dir)).toEqual({
      command: "pnpm run dev",
      setup: ["pnpm install --frozen-lockfile"],
    });
  });

  it("suggests npm ci for a package-lock", () => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { start: "node ." } }));
    writeFileSync(join(dir, "package-lock.json"), "");
    expect(devServerSuggestion(dir)).toEqual({
      command: "npm run start",
      setup: ["npm ci"],
    });
  });

  it("suggests nothing without a package", () => {
    expect(devServerSuggestion(dir)).toEqual({ command: null, setup: [] });
  });
});

describe("saving the dev server settings", () => {
  it("keeps every other key and writes the dev server and setup", () => {
    write({ checks: ["pnpm test"], defaultProvider: "claude", custom: { keep: true } });
    const { content, expectedSha256 } = save();
    const next = JSON.parse(content) as Record<string, unknown>;
    expect(next).toMatchObject({
      checks: ["pnpm test"],
      defaultProvider: "claude",
      custom: { keep: true },
      devServer: { command: "pnpm dev", port: 5173 },
      setup: ["pnpm install"],
    });
    expect(expectedSha256).toBe(readDevServerSettings(dir).sha256);
    expect(content.endsWith("\n")).toBe(true);
  });

  it("removes the keys it is given nothing for", () => {
    write({ devServer: "pnpm dev", setup: ["pnpm install"], checks: ["pnpm test"] });
    const { content } = save({ devServer: null, setup: [] });
    expect(JSON.parse(content)).toEqual({ checks: ["pnpm test"] });
  });

  it("is idempotent", () => {
    write({ checks: ["pnpm test"] });
    const first = save();
    writeFileSync(file(), first.content);
    const second = save({ expectedSha256: sha(first.content) });
    expect(second.content).toBe(first.content);
  });

  it("refuses a file changed since it was read", () => {
    write({ checks: ["pnpm test"] });
    const stale = readDevServerSettings(dir).sha256;
    write({ checks: ["pnpm test"], setup: ["pnpm install"] });
    expect(codeOf(() => save({ expectedSha256: stale }))).toBe("project_config_changed");
  });

  it("refuses a broken or non-object file instead of overwriting it", () => {
    write("[1, 2]");
    expect(codeOf(() => save({ expectedSha256: readDevServerSettings(dir).sha256 }))).toBe(
      "project_config_invalid",
    );
    write("{ broken");
    expect(codeOf(() => save({ expectedSha256: readDevServerSettings(dir).sha256 }))).toBe(
      "project_config_invalid",
    );
  });

  it("refuses a save that would make the config invalid", () => {
    write({ checks: ["pnpm test"] });
    expect(
      codeOf(() =>
        save({
          devServer: {
            command: "pnpm dev",
            port: 70_000,
          } as unknown as UpdateProjectDevServerRequest["devServer"],
        }),
      ),
    ).toBe("invalid_project_config");
    expect(readFileSync(file(), "utf8")).toContain("pnpm test");
  });
});
