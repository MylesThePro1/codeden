// Biggest functions by AST span, via Vite's bundled Oxc parser (parseSync).
// Method: walk the Oxc AST; every FunctionDeclaration / ArrowFunctionExpression /
// FunctionExpression / method / accessor counts, span = end-offset line - start-offset
// line + 1. Expression-bodied arrows included (their spans are tiny). Source only:
// no tests, no drizzle, no shadcn ui. Usage: node scripts/measure-functions.mjs
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const requireFromWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { parseSync } = requireFromWeb("vite");

const files = execSync("git ls-files", { encoding: "utf8" })
  .split(/\r?\n/)
  .filter(Boolean)
  .filter((f) => /\.(ts|tsx)$/.test(f))
  .filter(
    (f) => !/(^|\/)(test|tests|__tests__|e2e)\//.test(f) && !/\.(test|spec)\.[tj]sx?$/.test(f),
  )
  .filter(
    (f) => !/^apps\/server\/drizzle\//.test(f) && !/^apps\/web\/src\/components\/ui\//.test(f),
  );

const FN_TYPES = new Set(["FunctionDeclaration", "ArrowFunctionExpression", "FunctionExpression"]);
const results = [];

function lineStarts(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") starts.push(i + 1);
  return starts;
}
function lineAt(starts, offset) {
  let lo = 0,
    hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}
const nodeName = (n) => n?.name || n?.value || null;

function walk(node, file, starts, parentName) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const c of node) walk(c, file, starts, parentName);
    return;
  }
  if (typeof node.type !== "string") return;
  let name = parentName;
  if (node.type === "VariableDeclarator" && node.id) name = nodeName(node.id) || name;
  if (node.type === "Property" || node.type === "PropertyDefinition")
    name = nodeName(node.key) || name;
  if (node.type === "MethodDefinition") name = nodeName(node.key) || name;
  if (FN_TYPES.has(node.type)) {
    const fnName = nodeName(node.id) || name || "(anonymous)";
    const start = lineAt(starts, node.start);
    const end = lineAt(starts, Math.max(node.start, node.end - 1));
    results.push({ span: end - start + 1, file, line: start, name: fnName });
  }
  for (const k of Object.keys(node)) {
    if (k === "loc" || k === "range") continue;
    walk(node[k], file, starts, name);
  }
}

for (const f of files) {
  let src;
  try {
    src = readFileSync(f, "utf8");
  } catch {
    continue;
  }
  let program;
  try {
    program = parseSync(f, src).program;
  } catch {
    continue;
  }
  walk(program, f, lineStarts(src), null);
}
results.sort((a, b) => b.span - a.span);
console.log("total functions (OxC AST):", results.length);
for (const r of results.slice(0, 30)) console.log(`${r.span}\t${r.file}:${r.line}\t${r.name}`);
const over = (n) => results.filter((r) => r.span > n).length;
console.log(`\n>50: ${over(50)}  >100: ${over(100)}  >200: ${over(200)}  >300: ${over(300)}`);
console.log("\n--- apps/server/src only, top 12");
results
  .filter((r) => r.file.startsWith("apps/server/src"))
  .slice(0, 12)
  .forEach((r) => {
    console.log(`${r.span}\t${r.file}:${r.line}\t${r.name}`);
  });
console.log("\n--- packages/providers/src only, top 8");
results
  .filter((r) => r.file.startsWith("packages/providers/src"))
  .slice(0, 8)
  .forEach((r) => {
    console.log(`${r.span}\t${r.file}:${r.line}\t${r.name}`);
  });
