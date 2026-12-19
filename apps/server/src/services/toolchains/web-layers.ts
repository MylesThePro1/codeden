import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type {
  DesignToCodeProbe,
  DesignTokensProbe,
  WebLibraryCategory,
  WebLibraryProbe,
} from "@codeden/contracts";
import { isDtcgTokens } from "@codeden/contracts";

/**
 * The design and library probes behind the web toolchain report: design-to-code MCP
 * wiring, DTCG design tokens and the front-end library layers. All file reads only, all
 * bounded (fixed paths, a cap on files and bytes), and none of them installs or starts
 * anything.
 */

/** Figma's hosted MCP server (verified at help.figma.com, 2026-12-18). */
export const FIGMA_MCP_URL = "https://mcp.figma.com/mcp";
const FIGMA_MCP_HOST = "mcp.figma.com";

/**
 * Front-end library layers, one entry per category: package names to look for, and name
 * prefixes for families published under many packages (Fontsource's fonts).
 */
const LIBRARY_LAYERS: Array<{
  category: WebLibraryCategory;
  names: string[];
  prefixes?: string[];
}> = [
  {
    category: "animation",
    names: [
      "motion",
      "framer-motion",
      "gsap",
      "lenis",
      "rive",
      "@rive-app/react-canvas",
      "lottie-react",
      "lottie-web",
      "@lottiefiles/dotlottie-react",
    ],
  },
  {
    category: "3d",
    names: ["three", "babylonjs", "@babylonjs/core", "playcanvas", "typegpu"],
  },
  { category: "charts", names: ["recharts", "echarts", "d3", "@visx/shape", "@deck.gl/core"] },
  {
    category: "forms",
    names: [
      "react-hook-form",
      "zod",
      "valibot",
      "@tanstack/react-form",
      "conform",
      "@conform-to/react",
    ],
  },
  { category: "typography", names: [], prefixes: ["@fontsource"] },
  { category: "icons", names: ["lucide-react", "@iconify/react", "react-icons"] },
  { category: "images", names: ["sharp", "next-image-export-optimizer"] },
  {
    category: "state",
    names: ["@tanstack/react-query", "zustand", "jotai", "redux", "@reduxjs/toolkit"],
  },
  {
    category: "data",
    names: [
      "@trpc/server",
      "@trpc/client",
      "graphql",
      "@graphql-codegen/cli",
      "openapi-typescript",
      "prisma",
      "@prisma/client",
      "drizzle-orm",
      "hono",
      "fastify",
    ],
  },
];

/** The libraries installed in the manifest, grouped in layer order. */
export function librariesOf(deps: Set<string>): WebLibraryProbe[] {
  const found: WebLibraryProbe[] = [];
  for (const layer of LIBRARY_LAYERS) {
    for (const name of layer.names) {
      if (deps.has(name)) {
        found.push({ category: layer.category, name, evidence: [`package.json (${name})`] });
      }
    }
    for (const prefix of layer.prefixes ?? []) {
      const name = [...deps].filter((dep) => dep.startsWith(prefix)).sort()[0];
      if (name) {
        found.push({ category: layer.category, name, evidence: [`package.json (${name})`] });
      }
    }
  }
  return found;
}

/** Folders scanned one level deep for token JSON, then the manifest files at the root. */
const TOKEN_DIRS = ["tokens", "design-tokens", "src/tokens", "src/styles/tokens", "styles/tokens"];
const TOKEN_FILES = ["tokens.json", "design-tokens.json"];
/** Most JSON files read per folder, and the largest one read at all (a token file is small). */
const TOKEN_MAX_FILES = 10;
const TOKEN_MAX_BYTES = 512 * 1024;

/** A parsed JSON file, or null when it is too big, unreadable or not JSON. */
function readJson(file: string): unknown {
  try {
    if (statSync(file).size > TOKEN_MAX_BYTES) return null;
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** DTCG token files in the bounded locations, relative to the project folder. */
export function tokenFilesOf(dir: string): string[] {
  const files: string[] = [];
  const add = (file: string) => {
    if (isDtcgTokens(readJson(file))) files.push(relative(dir, file).split("\\").join("/"));
  };
  for (const name of TOKEN_FILES) add(join(dir, name));
  for (const folder of TOKEN_DIRS) {
    const full = join(dir, folder);
    let entries: string[];
    try {
      entries = readdirSync(full).filter((entry) => entry.endsWith(".json"));
    } catch {
      continue;
    }
    for (const entry of entries.slice(0, TOKEN_MAX_FILES)) add(join(full, entry));
  }
  return files;
}

/** DTCG tokens and whether Style Dictionary can build them into platform outputs. */
export function tokensOf(dir: string, deps: Set<string>): DesignTokensProbe {
  const files = tokenFilesOf(dir);
  const styleDictionary = deps.has("style-dictionary");
  return {
    state: files.length === 0 ? "none" : styleDictionary ? "build" : "authored",
    files,
    styleDictionary,
    evidence: [
      ...files.map((file) => `${file} (DTCG)`),
      ...(styleDictionary ? ["package.json (style-dictionary)"] : []),
    ],
  };
}

/**
 * Whether the project's `.mcp.json` registers Figma's MCP server. Only the project scope is
 * read: user-scope servers live in `~/.claude.json`, outside the project folder. The server
 * needs a sign-in the MCP client does, never CodeDen.
 */
export function designToCodeOf(dir: string): DesignToCodeProbe {
  const base = { tool: "figma" as const, codeConnect: existsSync(join(dir, "figma.config.json")) };
  const file = join(dir, ".mcp.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return {
      ...base,
      state: "not-configured",
      reason: "mcp-config-missing",
      evidence: [".mcp.json (not found)"],
    };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return {
      ...base,
      state: "not-configured",
      reason: "mcp-config-invalid",
      evidence: [".mcp.json (not valid JSON)"],
    };
  }
  const servers =
    typeof doc === "object" && doc !== null && !Array.isArray(doc)
      ? (doc as Record<string, unknown>).mcpServers
      : undefined;
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    return {
      ...base,
      state: "not-configured",
      reason: "figma-server-missing",
      evidence: [".mcp.json (no mcpServers)"],
    };
  }
  const entry = Object.entries(servers as Record<string, unknown>).find(([name, spec]) => {
    if (name.toLowerCase().includes("figma")) return true;
    const url = (spec as Record<string, unknown> | null)?.url;
    if (typeof url !== "string") return false;
    try {
      return new URL(url).host === FIGMA_MCP_HOST;
    } catch {
      return false;
    }
  });
  if (!entry) {
    return {
      ...base,
      state: "not-configured",
      reason: "figma-server-missing",
      evidence: [".mcp.json (no Figma server)"],
    };
  }
  const [name, spec] = entry;
  const url = (spec as Record<string, unknown> | null)?.url;
  if (typeof url !== "string") {
    return {
      ...base,
      state: "not-configured",
      reason: "figma-server-not-http",
      evidence: [`.mcp.json (${name}: stdio)`],
    };
  }
  return {
    ...base,
    state: "configured",
    reason: null,
    evidence: [`.mcp.json (${name}: http ${url})`],
  };
}
