import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoMap } from "../src/mcp/tools/repo-map";
import {
  buildRepoMap,
  buildRepoMapFromSource,
  REPO_MAP_CAPS,
  repoMapNote,
  symbolsOf,
} from "../src/services/sessions/repo-map";

function repo(): string {
  return mkdtempSync(join(tmpdir(), "codeden-repo-map-"));
}

function file(root: string, path: string, text = "export function f() {}\n"): string {
  const full = join(root, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
  return full;
}

describe("repository map", () => {
  it("preserves shipped default caps", () => {
    expect(REPO_MAP_CAPS).toEqual({
      maxFiles: 400,
      maxSymbolsPerFile: 20,
      maxChars: 6_000,
      maxFileBytes: 512 * 1024,
    });
  });

  it("outlines source files, sorted, and skips vendor folders", () => {
    const root = repo();
    file(root, "src/b.ts", "export class Beta {}\nexport const gamma = 1;\n");
    file(root, "src/a.py", "class Alpha:\n    def run(self):\n        pass\n");
    file(root, "node_modules/pkg/index.ts");
    file(root, ".git/hooks/x.ts");
    file(root, "README.md", "# docs");
    const map = buildRepoMap(root);
    expect(map.text.split("\n")).toEqual(["src/a.py: Alpha, run", "src/b.ts: Beta, gamma"]);
    expect(map).toMatchObject({ files: 2, symbols: 4, truncated: false });
  });

  it("is bounded by files, characters and symbols per file", () => {
    const root = repo();
    for (const name of ["a", "b", "c"]) file(root, `src/${name}.ts`);
    expect(buildRepoMap(root, { maxFiles: 2 }).truncated).toBe(true);
    expect(buildRepoMap(root, { maxFiles: 2 }).files).toBe(2);
    expect(buildRepoMap(root, { maxChars: 5 }).truncated).toBe(true);
    const many = repo();
    file(
      many,
      "src/many.ts",
      Array.from({ length: 30 }, (_, i) => `export const s${i} = ${i};`).join("\n"),
    );
    expect(buildRepoMap(many, { maxSymbolsPerFile: 5 }).symbols).toBe(5);
  });

  it("keeps a symbol once and reads only known languages", () => {
    expect(symbolsOf("function a() {}\nfunction a() {}\nconst b = 1;", "ts", 10)).toEqual([
      "a",
      "b",
    ]);
    expect(buildRepoMap(repo()).text).toBe("");
    expect(repoMapNote(repo())).toBeNull();
  });

  it("extracts per-language symbols for TS/JS, Python, Go, Rust, Java, Kotlin and skips comments", () => {
    expect(
      symbolsOf(
        [
          "// export function commentedOut() {}",
          "/* export class BlockCommented {} */",
          "export async function loadUser() {}",
          "export interface UserRecord {}",
          "export type UserId = string;",
          "export enum Role { Admin }",
          "export const DEFAULT_ROLE = 'user';",
        ].join("\n"),
        "ts",
        20,
      ),
    ).toEqual(["loadUser", "UserRecord", "UserId", "Role", "DEFAULT_ROLE"]);

    expect(
      symbolsOf(
        [
          "# def hidden(): pass",
          "MAX_RETRIES = 3",
          "class Worker:",
          "    async def run(self):",
          "        pass",
        ].join("\n"),
        "py",
        20,
      ),
    ).toEqual(["MAX_RETRIES", "Worker", "run"]);

    expect(
      symbolsOf(
        [
          "// func ignored() {}",
          "type Service interface{}",
          "type Config struct{}",
          "func (s *Service) Start() {}",
          'const Version = "1"',
        ].join("\n"),
        "go",
        20,
      ),
    ).toEqual(["Service", "Config", "Start", "Version"]);

    expect(
      symbolsOf(
        [
          "// fn nope() {}",
          "pub mod store;",
          "pub trait Codec {}",
          "pub struct Packet {}",
          "impl Codec for Packet {}",
          "pub async fn decode() {}",
          "macro_rules! log_event {}",
        ].join("\n"),
        "rs",
        20,
      ),
    ).toEqual(["store", "Codec", "Packet", "decode", "log_event"]);

    expect(
      symbolsOf(
        [
          "// class Ghost {}",
          "public record UserDto(String id) {}",
          "public class UserService {",
          "    public void saveUser(UserDto dto) {",
          "        if (dto == null) return;",
          "    }",
          "}",
        ].join("\n"),
        "java",
        20,
      ),
    ).toEqual(["UserDto", "UserService", "saveUser"]);

    expect(
      symbolsOf(
        [
          "// fun ghost() {}",
          "typealias Millis = Long",
          "data class Item(val id: String)",
          "sealed class Result",
          "object Registry",
          "fun String.toSlug(): String = this",
          "val DEFAULT_TIMEOUT = 30",
        ].join("\n"),
        "kt",
        20,
      ),
    ).toEqual(["Millis", "Item", "Result", "Registry", "toSlug", "DEFAULT_TIMEOUT"]);

    expect(symbolsOf("public class CSharpBox {}", "cs", 10)).toEqual(["CSharpBox"]);
    expect(symbolsOf("module Helpers\n  def self.ping\n  end\nend", "rb", 10)).toEqual([
      "Helpers",
      "ping",
    ]);
    expect(symbolsOf("class Handler {\n  public function run() {}\n}", "php", 10)).toEqual([
      "Handler",
      "run",
    ]);
  });

  it("ranks central and more-recent files first in opt-in ranked mode and keeps top files under maxChars", () => {
    const root = repo();
    const older = new Date("2026-01-01T00:00:00Z");
    const newer = new Date("2026-12-01T00:00:00Z");

    const alpha = file(root, "src/alpha.ts", "export function unusedAlpha() {}\n");
    const core = file(root, "src/core.ts", "export function coreHelper() {}\n");
    const consumerA = file(
      root,
      "src/consumerA.ts",
      'import { coreHelper } from "./core";\nexport function runA() { return coreHelper(); }\n',
    );
    const consumerB = file(
      root,
      "src/consumerB.ts",
      'import { coreHelper } from "./core";\nexport function runB() { return coreHelper(); }\n',
    );
    const recent = file(root, "src/zetaRecent.ts", "export function recentHelper() {}\n");

    utimesSync(alpha, older, older);
    utimesSync(core, older, older);
    utimesSync(consumerA, older, older);
    utimesSync(consumerB, older, older);
    utimesSync(recent, newer, newer);

    // Default outline mode remains alphabetical.
    expect(buildRepoMap(root).text.split("\n")[0]).toMatch(/^src\/alpha\.ts:/);

    // Ranked mode promotes src/core.ts (highest centrality), then recent over alpha.
    const ranked = buildRepoMap(root, { mode: "ranked" });
    const rankedPaths = ranked.text.split("\n").map((line) => line.split(":")[0]);
    expect(rankedPaths[0]).toBe("src/core.ts");
    expect(rankedPaths.indexOf("src/zetaRecent.ts")).toBeLessThan(
      rankedPaths.indexOf("src/alpha.ts"),
    );

    // Under maxChars, highest-ranked file survives truncation.
    const truncated = buildRepoMap(root, { mode: "ranked", maxChars: 35 });
    expect(truncated.truncated).toBe(true);
    expect(truncated.text).toContain("src/core.ts: coreHelper");
    expect(truncated.text).not.toContain("src/alpha.ts");
  });
});

function fakeSource(
  files: Record<string, string>,
  opts: { truncated?: boolean; mtimes?: Record<string, number> } = {},
): Parameters<typeof buildRepoMapFromSource>[0] {
  return {
    async list(_maxEntries?: number, path?: string) {
      const entries = Object.entries(files)
        .filter(([p]) => !path || p === path || p.startsWith(`${path}/`))
        .map(([p, text]) => ({
          path: p,
          kind: "file" as const,
          sizeBytes: Buffer.byteLength(text),
          ...(opts.mtimes?.[p] !== undefined ? { mtimeMs: opts.mtimes[p] } : {}),
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
      return { entries, truncated: opts.truncated ?? false };
    },
    async readFile(p: string) {
      const text = files[p];
      if (text === undefined) throw new Error(`not found: ${p}`);
      return { bytes: Buffer.from(text) };
    },
  };
}

describe("repository map (file rail)", () => {
  it("maps a requested subtree, excludes files outside it, and skips generated folders", async () => {
    const source = fakeSource({
      "src/index.ts": "export function main() {}\n",
      "src/util.ts": "export const util = 1;\n",
      "lib/other.ts": "export function other() {}\n",
      "src/dist/bundle.ts": "export function bundled() {}\n",
      "src/node_modules/pkg/index.ts": "export function pkg() {}\n",
      "src/build/out.ts": "export function out() {}\n",
      "src/vendor/v.ts": "export function vend() {}\n",
    });

    const map = await buildRepoMapFromSource(source, { subtree: "src" });

    expect(map.text.split("\n")).toEqual(["src/index.ts: main", "src/util.ts: util"]);
    expect(map).toMatchObject({ files: 2, symbols: 2, truncated: false, truncatedBy: null });
  });

  it("respects maxChars and reports which cap cut the output", async () => {
    const source = fakeSource({
      "a.ts": "export const alpha = 1;\n",
      "b.ts": "export const beta = 2;\n",
      "c.ts": "export const gamma = 3;\n",
    });

    const map = await buildRepoMapFromSource(source, { maxChars: 30 });

    expect(map.truncated).toBe(true);
    expect(map.truncatedBy).toBe("max_chars");
    expect(map.text).toContain("a.ts: alpha");
    expect(map.text).not.toContain("c.ts");
  });

  it("ranks by centrality over remote file rails without mtimeMs", async () => {
    const source = fakeSource({
      "a_unused.ts": "export function unused() {}\n",
      "b_consumer1.ts": 'import { shared } from "./z_shared";\nexport const one = shared;\n',
      "c_consumer2.ts": 'import { shared } from "./z_shared";\nexport const two = shared;\n',
      "z_shared.ts": "export function shared() {}\n",
    });

    const map = await buildRepoMapFromSource(source, { mode: "ranked", maxChars: 30 });
    expect(map.truncated).toBe(true);
    expect(map.truncatedBy).toBe("max_chars");
    expect(map.text).toContain("z_shared.ts: shared");
    expect(map.text).not.toContain("a_unused.ts");
  });

  it("reports max_files when the file cap cuts the output", async () => {
    const source = fakeSource({
      "a.ts": "export const a = 1;\n",
      "b.ts": "export const b = 2;\n",
      "c.ts": "export const c = 3;\n",
    });

    const map = await buildRepoMapFromSource(source, { maxFiles: 2 });

    expect(map.truncated).toBe(true);
    expect(map.truncatedBy).toBe("max_files");
    expect(map.files).toBe(2);
  });

  it("reports max_entries when the listing was cut off", async () => {
    const source = fakeSource({ "a.ts": "export const a = 1;\n" }, { truncated: true });

    const map = await buildRepoMapFromSource(source);

    expect(map.text).toBe("a.ts: a");
    expect(map.truncated).toBe(true);
    expect(map.truncatedBy).toBe("max_entries");
  });
});

describe("repo_map tool", () => {
  it("is registered as tool-search listed for agent and pm roles, not core", () => {
    expect(repoMap.name).toBe("repo_map");
    expect(repoMap.roles).toEqual(["agent", "pm"]);
    expect(repoMap.alwaysLoad).not.toBe(true);
    expect(repoMap.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("refuses when the runner cannot serve files (remote runner not connected)", async () => {
    const session = { id: "s1", cwd: "/workspace", projectId: "p1" };
    const runner = {
      isConnected: () => false,
      remote: () => ({ platform: "linux" }),
    };
    const services = {
      sessionRepo: { get: () => session },
      runner,
      runners: undefined,
      workspaceFs: () => ({
        root: "/workspace",
        remote: true,
        list: async () => ({ entries: [], truncated: false }),
      }),
    };

    await expect(
      repoMap.handler({} as never, { services, sessionId: "s1" } as never),
    ).rejects.toMatchObject({
      name: "ToolError",
      message: expect.stringContaining("not connected"),
    });
  });
});
