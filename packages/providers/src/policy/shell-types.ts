/** Which quoting rules to apply. `auto` is for callers that cannot tell the shell. */
export type ShellDialect = "posix" | "powershell" | "auto";

/** One simple command, such as `git commit -m msg` or `pnpm build > log`. */
export interface SimpleCommand {
  /** Words with quotes and escapes removed. Substitutions such as `$(pwd)` stay as written. */
  words: string[];
  /**
   * Output redirection targets (`> f`, `>> f`, `2> f`, `&> f`, `*> f`), and the items a PowerShell
   * variable on a drive assigns (`${C:\x} = …`, `./ps-variables`).
   */
  writes: string[];
  /**
   * Items a PowerShell variable on a drive reads (`${C:\Users\me\.ssh\id_rsa}` as a value, or
   * inside a double-quoted string or `@"…"@` here-string; `./ps-variables`).
   */
  reads?: string[];
  /** Command lists inside substitutions and subshells (`$(…)`, `(…)`, `<(…)`), in order. */
  nested: SimpleCommand[][];
  /**
   * Command lists inside braces, outside POSIX shells: a PowerShell script block (`if (…) { … }`,
   * `try { … } catch { … }`, `& { … }`, `function f { … }`), and a group or function body of a
   * shell that isn't known (`f() { …; }`). The words keep the block as written, so the rules that
   * read a block as an argument (`-NewName { … }`) still do.
   */
  blocks?: SimpleCommand[][];
  /** True when a block in it never closes, so what it runs can't be read. */
  unparsed?: boolean;
  /** Here-string words (`<<< text`), which the command reads on its input. */
  input?: string[];
  /**
   * The bodies of its heredocs (`<<EOF`), which it reads on its input. `quoted`: the delimiter was
   * quoted (`<<'EOF'`), so the shell expands nothing in the body.
   */
  heredocs?: Array<{ body: string; quoted: boolean }>;
  /**
   * The words and redirect targets that hold a `$` the shell expands (outside single quotes, not
   * escaped): a variable, a parameter or a substitution. `./variables` fills in the ones the
   * command line assigns.
   */
  vars?: Set<string>;
  /** The words written with a quote, so they are text and not a command's name. */
  quoted?: Set<string>;
  /** The targets and operator of the PowerShell assignment `./ps-assignments` dropped (`$x = `). */
  assignedTo?: string;
  /** The variables the command line had set before this command (`./variables`). */
  scope?: Scope;
  /** True when the command reads the output of the one before it (`a | b`, `a |& b`). */
  piped?: boolean;
  /**
   * PowerShell list arguments (`a,b`: unquoted commas, outside POSIX shells), each word with the
   * positions of its unquoted commas. A comma inside quotes or escaped is part of the name.
   */
  lists?: Map<string, number[]>;
  /**
   * True when the words are the right-hand side of a PowerShell assignment (`$p = '.env'`,
   * `$r = Remove-Item …`), whose target `./ps-assignments` dropped.
   */
  assigned?: boolean;
}

/** Variables by name: the plain values each may hold, or null when one is only known at run time. */
export type Scope = ReadonlyMap<string, readonly string[] | null>;

/** What a word may stand for as paths, from `from` on (after an attached option, `-fFILE`). */
export type WordPaths = (word: string, from: number) => string[];
