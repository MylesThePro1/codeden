import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoMap } from "../src/mcp/tools/repo-map";
import {
  buildRepoMap,
  buildRepoMapFromSource,
  repoMapNote,
  symbolsOf,
} from "../src/services/sessions/repo-map";

function repo(): string {
  return mkdtempSync(join(tmpdir(), "codeden-repo-map-"));
}

function file(root: string, path: string, text = "export function f() {}\n"): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

describe("repository map", () => {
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
});

function fakeSource(
  files: Record<string, string>,
  opts: { truncated?: boolean } = {},
): Parameters<typeof buildRepoMapFromSource>[0] {
  return {
    async list(_maxEntries?: number, path?: string) {
      const entries = Object.entries(files)
        .filter(([p]) => !path || p === path || p.startsWith(`${path}/`))
        .map(([p, text]) => ({
          path: p,
          kind: "file" as const,
          sizeBytes: Buffer.byteLength(text),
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
