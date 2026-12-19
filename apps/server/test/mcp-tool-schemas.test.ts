import { describe, expect, it } from "vitest";
import { describeTool } from "../src/mcp/registry";
import { allTools } from "../src/mcp/tools";

/**
 * Tool schemas are sent to every model that can call the tools. A schema that references
 * itself (a JSON value is a list of JSON values, an object of them) is refused by some
 * providers, which ends the session before its work starts - so no listed tool schema may be
 * recursive. Nested values are kept unconstrained instead, and validated where they are used.
 */

/** Every `$ref` inside a JSON schema node, in document order. */
function refsIn(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const value of node) refsIn(value, out);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") out.push(value);
      else refsIn(value, out);
    }
  }
  return out;
}

/** Resolve a local `#/...` JSON pointer against the schema root. */
function resolvePointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#")) return undefined;
  const pointer = ref.slice(1);
  if (!pointer) return root;
  if (!pointer.startsWith("/")) return undefined;
  let current: unknown = root;
  for (const part of pointer.slice(1).split("/")) {
    const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** The `$ref`s that can reach themselves again through the schema (a recursive schema). */
function recursiveRefs(root: unknown): string[] {
  const refs = [...new Set(refsIn(root))];
  const edges = new Map<string, string[]>();
  for (const ref of refs) {
    const target = resolvePointer(root, ref);
    edges.set(ref, target === undefined ? [] : [...new Set(refsIn(target))]);
  }
  const recursive: string[] = [];
  for (const start of refs) {
    const seen = new Set<string>();
    const stack = [...(edges.get(start) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === undefined || seen.has(next)) continue;
      if (next === start) {
        recursive.push(start);
        break;
      }
      seen.add(next);
      stack.push(...(edges.get(next) ?? []));
    }
  }
  return recursive;
}

describe("MCP tool schemas", () => {
  it("are not recursive, which some providers refuse", () => {
    const recursive = allTools.flatMap((tool) =>
      recursiveRefs(describeTool(tool).inputSchema).map((ref) => `${tool.name}: ${ref}`),
    );
    expect(recursive).toEqual([]);
  });
});
