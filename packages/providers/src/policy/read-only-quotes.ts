/**
 * The read-only allowlist's split of a command line into simple commands, aware of quotes
 * (`./read-only`). The plain split cuts at every `;`, `&&`, `||`, `|`, `&` and line break,
 * inside quotes too, so a quoted argument holding one (`gh pr list --jq ".[] | .number"`) is cut
 * into pieces that are then refused. Here an operator inside quotes is left alone, but only
 * where every shell that may run the command reads those quotes the same way: over-splitting
 * only refuses more, while under-splitting would let a shell run a command no check saw.
 *
 * The shells, and where the caller knows which one runs the command:
 * - `posix`: bash or zsh. Claude's Bash tool, which is a POSIX shell on every platform (Git
 *   Bash on Windows); the risk classifier reads it so too (`../claude/tools.ts`).
 * - `powershell`: Claude's PowerShell tool.
 * - `any`: not known. ACP agents and OpenCode run commands in a shell of their own choosing,
 *   which on Windows may be PowerShell or cmd; the classifier reads such a command as POSIX,
 *   PowerShell and cmd alike (`./shell-readings.ts`).
 * - unset: the plain split, unchanged. The risk classifier's own use (`./workdir.ts`) stays so.
 *
 * How each shell reads quotes:
 * - bash, zsh: `'…'` is literal to the next `'`; in `"…"` a backslash escapes the next character
 *   (`\"` doesn't close it); outside quotes a backslash escapes the next character.
 * - PowerShell: `'…'` is literal but for `''`, a literal quote; in `"…"` `""` is a literal quote
 *   and the backtick escapes, while `\` escapes nothing. The typographic quotes are quotes too,
 *   and a carriage return on its own ends a command.
 * - cmd: only `"` quotes, `'` is an ordinary character; outside quotes `^` escapes; `%NAME%`
 *   is expanded before the line is read, so a line holding `%` is not read.
 *
 * A quoted span holding a line break is not read. A carriage return on its own is refused for
 * every shell. Where PowerShell or cmd may run the command, these are refused too: `<#` and
 * `--%`, Unicode whitespace other than a space or a tab, typographic quotes, `\"`, and two or
 * more `%` or `!`; so is any of `& | < > ^ % !` inside quotes (a `.cmd`/`.bat` program, or a
 * shim for one, gets its arguments through cmd), and a `\` outside quotes before whitespace, a
 * quote or the end of the line (bash escapes it; they don't).
 *
 * The checks after the split read quotes bash's way (`unquoted` and `parseShellWords` in
 * `./shell-words`). A command is refused when a shell that may run it leaves a character those
 * checks treat as quoted outside its quotes, and that character means something to a shell
 * (`; & | < > ( ) { } $ @` or a line break). Where a shell's reading can't be made, a command
 * with such a character inside the allowlist's quotes is refused, and any other falls back to
 * the plain split.
 */

/** The shell that runs a read-only session's command (see the top of this file). */
export type ReadOnlyShell = "posix" | "powershell" | "any";

/** Where each character sits inside quotes (the quotes included), or undefined when unknown. */
export type QuotedSpans = boolean[] | undefined;

const LINE_BREAKS = new Set(["\n", "\r", "\u0085", "\u2028", "\u2029"]);
/** Characters that mean something to a shell outside quotes. */
const SPECIAL = new Set([";", "&", "|", "<", ">", "(", ")", "{", "}", "$", "@", ...LINE_BREAKS]);
/** Characters cmd acts on in what a `.cmd`/`.bat` program gets from PowerShell. */
const CMD_META = new Set(["&", "|", "<", ">", "^", "%", "!"]);
/** Typographic quotes, which PowerShell reads as quotes. */
const TYPOGRAPHIC = new Set(["\u2018", "\u2019", "\u201A", "\u201B", "\u201C", "\u201D", "\u201E"]);
/** PowerShell's single quotes: `'` and U+2018 to U+201B. */
const PS_SINGLE = new Set(["'", "\u2018", "\u2019", "\u201A", "\u201B"]);
/** PowerShell's double quotes: `"` and U+201C to U+201E. */
const PS_DOUBLE = new Set(['"', "\u201C", "\u201D", "\u201E"]);
/**
 * Whitespace other than a space, a tab, `\n` and `\r`: PowerShell separates arguments or
 * lines at it; bash doesn't.
 */
const OTHER_WHITESPACE =
  /[\v\f\u0085\u00A0\u1680\u180E\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/u;
/** Operator characters, replaced inside quotes by private-use stand-ins before the split. */
const STAND_INS = new Map([
  [";", "\uE000"],
  ["&", "\uE001"],
  ["|", "\uE002"],
  ["<", "\uE003"],
  [">", "\uE004"],
]);
const BACK = new Map([...STAND_INS].map(([op, sub]) => [sub, op]));

/**
 * Mark `from` to `to` (inclusive) as quoted, unless the quoted text holds a line break: then
 * the reading is not made.
 */
function mark(spans: boolean[], command: string, from: number, to: number): boolean {
  for (const c of command.slice(from + 1, to)) if (LINE_BREAKS.has(c)) return false;
  spans.fill(true, from, to + 1);
  return true;
}

/** Where bash and zsh see quotes, or undefined when that can't be read here. */
export function posixQuotes(command: string): QuotedSpans {
  const spans = new Array<boolean>(command.length).fill(false);
  let i = 0;
  while (i < command.length) {
    const c = command[i] as string;
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c !== "'" && c !== '"') {
      i += 1;
      continue;
    }
    // `$'…'` and `$"…"` are other quoting, not read here.
    if (command[i - 1] === "$") return undefined;
    let close: number;
    if (c === "'") {
      close = command.indexOf("'", i + 1);
    } else {
      close = i + 1;
      while (close < command.length && command[close] !== '"') {
        close += command[close] === "\\" ? 2 : 1;
      }
    }
    if (close < 0 || close >= command.length || !mark(spans, command, i, close)) return undefined;
    i = close + 1;
  }
  return spans;
}

/** Where PowerShell sees quotes, or undefined when that can't be read here. */
export function powershellQuotes(command: string): QuotedSpans {
  const spans = new Array<boolean>(command.length).fill(false);
  let i = 0;
  while (i < command.length) {
    const c = command[i] as string;
    if (c === "`") {
      i += 2;
      continue;
    }
    const kind = PS_SINGLE.has(c) ? PS_SINGLE : PS_DOUBLE.has(c) ? PS_DOUBLE : undefined;
    if (!kind) {
      i += 1;
      continue;
    }
    let close = i + 1;
    for (;;) {
      if (close >= command.length) return undefined;
      const d = command[close] as string;
      if (kind === PS_DOUBLE && d === "`") {
        close += 2;
      } else if (kind.has(d)) {
        // A doubled quote is a literal one.
        if (!kind.has(command[close + 1] ?? "")) break;
        close += 2;
      } else {
        close += 1;
      }
    }
    if (!mark(spans, command, i, close)) return undefined;
    i = close + 1;
  }
  return spans;
}

/** Where cmd sees quotes, or undefined when that can't be read here (`%`, an unclosed quote). */
export function cmdQuotes(command: string): QuotedSpans {
  // `%NAME%` is expanded before cmd reads the line.
  if (command.includes("%")) return undefined;
  const spans = new Array<boolean>(command.length).fill(false);
  let i = 0;
  while (i < command.length) {
    const c = command[i] as string;
    if (c === "^") {
      if (LINE_BREAKS.has(command[i + 1] ?? "\n")) return undefined;
      i += 2;
      continue;
    }
    if (c !== '"') {
      i += 1;
      continue;
    }
    const close = command.indexOf('"', i + 1);
    if (close < 0 || !mark(spans, command, i, close)) return undefined;
    i = close + 1;
  }
  return spans;
}

/** The same pattern `unquoted` (`./shell-words`) blanks quoted parts with. */
const ALLOWLIST_QUOTES = /"(?:[^"\\]|\\.)*"?|'[^']*'?/g;

/** The allowlist's reading of a command's quotes: where they are, and the command blanked. */
function allowlistQuoting(command: string): { spans: boolean[]; blanked: string } {
  const spans = new Array<boolean>(command.length).fill(false);
  for (const m of command.matchAll(ALLOWLIST_QUOTES)) {
    spans.fill(true, m.index, m.index + m[0].length);
  }
  return { spans, blanked: command.replace(ALLOWLIST_QUOTES, " ") };
}

/** Why a command may not run where PowerShell or cmd may, before any split, or undefined. */
function windowsShellsDenial(command: string): string | undefined {
  if (/<#|--%/.test(command)) {
    return "PowerShell block comments (<#) and --% are not allowed in a read-only session";
  }
  if (OTHER_WHITESPACE.test(command)) {
    return "PowerShell reads Unicode whitespace other than a space or a tab as a separator, so it is not allowed in a read-only session; use a plain space";
  }
  if ([...command].some((c) => TYPOGRAPHIC.has(c))) {
    return "PowerShell reads typographic quotes as quotes, so they are not allowed in a read-only session; use ' or \" instead";
  }
  if (command.includes('\\"')) {
    return "PowerShell doesn't read \\ as an escape, so \\\" is not allowed in a read-only session; write the argument without it";
  }
  if ((command.match(/%/g)?.length ?? 0) >= 2) {
    return "cmd expands %NAME% before it reads a command, so two % signs are not allowed in a read-only session";
  }
  if ((command.match(/!/g)?.length ?? 0) >= 2) {
    return "cmd may expand !NAME! before it runs a command, so two ! signs are not allowed in a read-only session";
  }
  return undefined;
}

/** Whether `c` (the character after a `\`) is whitespace, a quote, a line break or nothing. */
const endsWord = (c: string | undefined) =>
  c === undefined || /\s/.test(c) || c === '"' || c === "'" || LINE_BREAKS.has(c);

/** Why `name`'s reading of the quotes differs, with how to write the command instead. */
function differs(shell: ReadOnlyShell, name: string, c: string): string {
  const shown = LINE_BREAKS.has(c) ? "a line break" : c;
  const how =
    shell === "any"
      ? "write it so bash, PowerShell and cmd all read it alike: double quotes with no \\, \" or % inside (cmd doesn't take single quotes as quotes)"
      : shell === "powershell"
        ? 'quote it the PowerShell way (no \\" inside double quotes)'
        : 'quote it so the quotes are plain to read (no \\" outside quotes)';
  return `${name} may read the quotes around ${shown} differently, so it is not allowed in a read-only session; ${how}`;
}

/** The shells that may run a command, by name, with their reading of its quotes. */
function readings(command: string, shell: ReadOnlyShell): [string, QuotedSpans][] {
  if (shell === "posix") return [["bash", posixQuotes(command)]];
  if (shell === "powershell") return [["PowerShell", powershellQuotes(command)]];
  return [
    ["bash", posixQuotes(command)],
    ["PowerShell", powershellQuotes(command)],
    ["cmd", cmdQuotes(command)],
  ];
}

/**
 * The simple commands of `command`, or why it is refused. `shell` is the shell that runs it
 * (unset: the plain split, unchanged); `plain` is the plain split and `unquoted` the blanking
 * of quoted parts from `./shell-words`.
 */
export function splitReadOnly(
  command: string,
  shell: ReadOnlyShell | undefined,
  plain: (command: string) => string[],
  unquoted: (command: string) => string,
): string[] | string {
  if (!shell) return plain(command);
  // PowerShell starts a new command at a carriage return on its own; bash doesn't, but the
  // classifier's own reading of a POSIX line does, so it is refused on every path.
  if (/\r(?!\n)/.test(command)) {
    return "a carriage return on its own may start a new command, so it is not allowed in a read-only session";
  }
  if (shell !== "posix") {
    const refused = windowsShellsDenial(command);
    if (refused) return refused;
  }
  const quoting = allowlistQuoting(command);
  // The later checks must read the same quoted parts this split hides.
  if (quoting.blanked !== unquoted(command)) return plain(command);
  if (shell !== "posix") {
    const ps = powershellQuotes(command);
    for (let i = 0; i < command.length; i += 1) {
      const c = command[i] as string;
      if (CMD_META.has(c) && (quoting.spans[i] || ps === undefined || ps[i])) {
        return "a .cmd or .bat program gets a quoted &, |, <, >, ^, % or ! from PowerShell or cmd without its quotes, so it is not allowed in a read-only session; leave them out of quoted arguments here";
      }
      // The later checks read `\` before a space or a quote bash's way, as part of the word;
      // PowerShell and cmd read it as an ordinary character. A Windows path passes.
      if (c === "\\" && endsWord(command[i + 1]) && !(quoting.spans[i] && ps?.[i])) {
        return "PowerShell and cmd don't read \\ as an escape, so \\ before a space, a quote or the end of the line is not allowed outside quotes in a read-only session; quote the argument instead";
      }
    }
  }
  // A stand-in already in the command would be read back as an operator.
  if ([...BACK.keys()].some((c) => command.includes(c))) return plain(command);
  const shells = readings(command, shell);
  for (const [name, spans] of shells) {
    for (let i = 0; i < command.length; i += 1) {
      const c = command[i] as string;
      if (quoting.spans[i] && !spans?.[i] && SPECIAL.has(c)) {
        return differs(shell, name, c);
      }
    }
  }
  // A shell whose reading can't be made: only text without a meaningful character inside
  // the allowlist's quotes can be left to the plain split.
  if (shells.some(([, spans]) => spans === undefined)) return plain(command);
  let masked = "";
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i] as string;
    masked += quoting.spans[i] ? (STAND_INS.get(c) ?? c) : c;
  }
  return plain(masked).map((part) => [...part].map((c) => BACK.get(c) ?? c).join(""));
}
