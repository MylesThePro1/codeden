import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPlugins } from "../src/services/plugins/plugin-loader";

function project(): string {
  return mkdtempSync(join(tmpdir(), "codeden-plugins-"));
}

function plugin(
  root: string,
  folder: string,
  manifest: unknown,
  files: Record<string, string> = {},
): string {
  const dir = join(root, ".codeden", "plugins", folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.json"), JSON.stringify(manifest));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const valid = {
  name: "lint-helper",
  version: "1.0.0",
  entry: "index.js",
  tools: [{ name: "lint", description: "Run the linter", command: "pnpm lint" }],
  skills: ["skills/review"],
};

describe("plugin loader", () => {
  it("loads a valid plugin with its entry and skills", () => {
    const root = project();
    const dir = plugin(root, "lint-helper", valid, {
      "index.js": "export {}",
      "skills/review/SKILL.md": "---\ndescription: Review a change\n---\n",
    });
    const found = loadPlugins(root);
    expect(found.problems).toEqual([]);
    expect(found.plugins).toHaveLength(1);
    expect(found.plugins[0]?.dir).toBe(dir);
    expect(found.plugins[0]?.manifest.tools[0]?.name).toBe("lint");
  });

  it("has no plugins when the folder is missing", () => {
    expect(loadPlugins(project())).toEqual({ plugins: [], problems: [] });
  });

  it("reports each entry that doesn't load and keeps the good ones", () => {
    const root = project();
    plugin(
      root,
      "good",
      { ...valid, name: "good" },
      {
        "index.js": "",
        "skills/review/SKILL.md": "",
      },
    );
    plugin(root, "renamed", valid, { "index.js": "" });
    plugin(root, "no-entry", { ...valid, name: "no-entry" });
    plugin(root, "no-skill-file", { ...valid, name: "no-skill-file" }, { "index.js": "" });
    plugin(root, "escaping", { ...valid, name: "escaping", entry: "../outside.js" });
    plugin(root, "dup-tools", {
      ...valid,
      name: "dup-tools",
      tools: [
        { name: "same", description: "a", command: "a" },
        { name: "same", description: "b", command: "b" },
      ],
    });
    const dir = join(root, ".codeden", "plugins", "bad-json");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "plugin.json"), "{ nope");
    const found = loadPlugins(root);
    expect(found.plugins.map((p) => p.folder)).toEqual(["good"]);
    const problems = found.problems.join("\n");
    expect(problems).toContain('renamed: manifest name "lint-helper" must match its folder');
    expect(problems).toContain('no-entry: entry "index.js" is missing');
    expect(problems).toContain('no-skill-file: skill "skills/review" is missing SKILL.md');
    expect(problems).toContain("escaping/plugin.json: entry: entry must be relative");
    expect(problems).toContain('dup-tools/plugin.json: tools[1].name: duplicate tool name "same"');
    expect(problems).toContain("bad-json/plugin.json: not valid JSON");
  });
});
