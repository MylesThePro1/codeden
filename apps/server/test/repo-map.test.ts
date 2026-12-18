import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRepoMap, repoMapNote, symbolsOf } from "../src/services/sessions/repo-map";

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
