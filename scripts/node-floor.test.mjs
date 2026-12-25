// The Node.js floor and the guard that keeps the hybrid TLS default.
//
// Node.js 24.5.0 (OpenSSL 3.5) offers the hybrid X25519MLKEM768 key exchange by default.
// This test holds every place that declares the floor to it, and refuses the TLS options
// that would replace the default list with a classical one: `ecdhCurve`, `tls.DEFAULT_ECDH_CURVE`
// and a TLS `groups` option.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(join(ROOT, file), "utf8");

function trackedFiles() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", env });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
}

/** The floor as contracts write it, read as text so this guard needs no build. */
function floorVersion() {
  const text = read("packages/contracts/src/node-runtime.ts");
  const match = /export const MIN_NODE_VERSION = "(\d+)\.(\d+)\.(\d+)";/.exec(text);
  if (!match) throw new Error("MIN_NODE_VERSION not found in node-runtime.ts");
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

const atLeast = (version, floor) => {
  for (let i = 0; i < 3; i += 1) {
    if ((version[i] ?? 0) !== floor[i]) return (version[i] ?? 0) > floor[i];
  }
  return true;
};

/**
 * Whether a Node.js version spec meets the floor. A bare major (`24`) resolves to the newest
 * release of that line, so it passes when the major is at least the floor's; a partial or full
 * version (`24.5`, `24.22.1`) must be at or above it. `lts/*`, `node`, `latest` and `current`
 * always resolve to a newer line.
 */
function specMeetsFloor(spec, floor) {
  const value = String(spec)
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^v/, "")
    .replace(/\.x$/, "");
  if (["lts/*", "node", "latest", "current"].includes(value)) return true;
  const parts = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(value);
  if (!parts) return false;
  if (parts[2] === undefined) return Number(parts[1]) >= floor[0];
  return atLeast([Number(parts[1]), Number(parts[2]), Number(parts[3] ?? 0)], floor);
}

/** Files that carry runtime code, scripts or CI: the places a TLS option could be set. */
function scannedFiles(files) {
  return files.filter((file) => {
    if (/\.test\.|\/test\/|\/e2e\/|\/__tests__\//.test(file)) return false;
    if (/^(apps|packages)\/[^/]+\/(src|scripts|docker)\//.test(file)) {
      return /\.(ts|tsx|mts|cts|js|mjs|cjs|sh)$|Dockerfile$/.test(file);
    }
    if (file.startsWith("scripts/")) return /\.(mjs|js|cjs|ts|sh)$/.test(file);
    if (file.startsWith(".github/")) return /\.ya?ml$/.test(file);
    return /^[^/]+\.(config\.)?(mjs|js|cjs|ts)$/.test(file);
  });
}

const TLS_IMPORT =
  /from\s+["'](?:node:)?(?:tls|https|http2)["']|require\(["'](?:node:)?(?:tls|https|http2)["']\)/;

/** The options that would replace the hybrid default, with what to do instead. */
const FORBIDDEN = [
  {
    name: "ecdhCurve",
    pattern: /\becdhCurve\b/,
    fix: "leave the TLS key exchange groups at the runtime's default",
  },
  {
    name: "tls.DEFAULT_ECDH_CURVE",
    pattern: /\bDEFAULT_ECDH_CURVE\b/,
    fix: "leave the TLS key exchange groups at the runtime's default",
  },
  {
    name: "TLS groups option",
    pattern: /\bgroups\s*:/,
    onlyWith: TLS_IMPORT,
    fix: "leave the TLS key exchange groups at the runtime's default",
  },
];

function findForbidden(file, text) {
  const hits = [];
  for (const rule of FORBIDDEN) {
    if (rule.onlyWith && !rule.onlyWith.test(text)) continue;
    text.split("\n").forEach((line, index) => {
      if (/^\s*(\/\/|\*|#)/.test(line)) return; // comments describe, they don't set
      if (rule.pattern.test(line)) hits.push(`${file}:${index + 1}: ${rule.name} (${rule.fix})`);
    });
  }
  return hits;
}

describe("Node.js floor", () => {
  const floor = floorVersion();
  const floorText = floor.join(".");
  const files = trackedFiles();

  it("engines.node is the floor in the root and the published CLI", () => {
    for (const file of ["package.json", "apps/cli/package.json"]) {
      const engines = JSON.parse(read(file)).engines ?? {};
      expect(engines.node, `${file} engines.node`).toBe(`>=${floorText}`);
    }
  });

  it("the CLI and the setup check refuse a Node.js below the floor", () => {
    expect(read("apps/cli/src/main.ts")).toMatch(
      /if \(!meetsMinNodeVersion\(process\.versions\.node\)\) \{/,
    );
    expect(read("apps/server/src/services/setup/checks.ts")).toMatch(
      /if \(!meetsMinNodeVersion\(nodeVersion\)\) \{/,
    );
  });

  it("nvm, every workflow and every Dockerfile are at or above the floor", () => {
    const bad = [];
    const nvmrc = read(".nvmrc").trim();
    if (!specMeetsFloor(nvmrc, floor)) bad.push(`.nvmrc: ${nvmrc}`);
    for (const file of files.filter((f) => f.startsWith(".github/") && /\.ya?ml$/.test(f))) {
      read(file)
        .split("\n")
        .forEach((line, index) => {
          const match = /^\s*node-version:\s*(\S+)/.exec(line);
          if (match && !specMeetsFloor(match[1], floor))
            bad.push(`${file}:${index + 1}: node-version ${match[1]}`);
        });
    }
    for (const file of files.filter((f) => /(^|\/)Dockerfile[^/]*$/.test(f))) {
      read(file)
        .split("\n")
        .forEach((line, index) => {
          const match = /^\s*FROM\s+(?:--\S+\s+)?node:(\d+(?:\.\d+){0,2})/i.exec(line);
          if (match && !specMeetsFloor(match[1], floor))
            bad.push(`${file}:${index + 1}: node:${match[1]}`);
        });
    }
    expect(bad, `below Node.js ${floorText}`).toEqual([]);
  });

  it("nothing replaces the hybrid TLS key exchange default", () => {
    const scanned = scannedFiles(files);
    expect(scanned.length).toBeGreaterThan(100);
    const hits = scanned.flatMap((file) => findForbidden(file, read(file)));
    expect(hits).toEqual([]);
  });
});

describe("the guard's own matchers", () => {
  const floor = [24, 5, 0];

  it("reads version specs", () => {
    for (const ok of ["24", "26", "24.5", "24.5.0", "v24.22.1", "'24'", "24.x", "lts/*", "node"]) {
      expect(specMeetsFloor(ok, floor), ok).toBe(true);
    }
    for (const bad of ["22", "23", "24.4", "24.4.9", "22.20.0", "18.x", "", "lts/iron"]) {
      expect(specMeetsFloor(bad, floor), bad).toBe(false);
    }
  });

  it("catches the options that replace the default", () => {
    const tls = 'import { connect } from "node:tls";\n';
    expect(findForbidden("a.ts", "tls.connect({ ecdhCurve: 'X25519' });")).toHaveLength(1);
    expect(findForbidden("a.ts", "tls.DEFAULT_ECDH_CURVE = 'prime256v1';")).toHaveLength(1);
    expect(findForbidden("a.ts", `${tls}connect({ host, groups: "X25519" });`)).toHaveLength(1);
  });

  it("leaves alone what keeps the default", () => {
    const plain = "const groups: string[] = []; // a UI list, no TLS here";
    expect(findForbidden("a.ts", plain)).toEqual([]);
    expect(findForbidden("a.ts", "// never set ecdhCurve: it replaces the hybrid default")).toEqual(
      [],
    );
  });
});
