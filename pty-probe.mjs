import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pty = require("node-pty");

function runCase(label, env) {
  return new Promise((resolve) => {
    const cmd =
      "cmd /c \"echo PATH_IS:%PATH%\"; where.exe node; node --version; echo PATHEXT_IS:$env:PATHEXT";
    const p = pty.spawn("powershell.exe", ["-NoProfile", "-Command", cmd], {
      name: "xterm-256color",
      cols: 200,
      rows: 30,
      cwd: process.cwd(),
      env,
    });
    let out = "";
    p.onData((d) => (out += d));
    p.onExit(({ exitCode }) => resolve({ label, exitCode, out }));
    setTimeout(() => {
      try { p.kill(); } catch {}
      resolve({ label, exitCode: "timeout", out });
    }, 15000);
  });
}

const base = { ...process.env };
delete base.CODEDEN_HOME;

const cases = [
  ["inherited (Path key only)", base],
  ["Path + empty PATH (duplicate case)", { ...base, PATH: "" }],
  ["empty PATH only", (() => { const e = { ...base }; delete e.Path; e.PATH = ""; return e; })()],
  ["no PATH at all", (() => { const e = { ...base }; delete e.Path; delete e.PATH; return e; })()],
];

for (const [label, env] of cases) {
  const r = await runCase(label, env);
  console.log(`\n=== ${r.label} exit=${r.exitCode} ===`);
  console.log(r.out.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).filter((l) => l.trim()).slice(0, 12).join("\n"));
}
