import type { Scope, ShellDialect, SimpleCommand } from "./shell-types";

/** A command line another command runs, judged like a command line of its own (`./inline-scripts`). */
export interface InlineScript {
  /** The command line, as the shell gets it. */
  text: string;
  dialect: ShellDialect;
  /**
   * True when its output goes to the command that runs it rather than to the agent, like the
   * command a `for /f` loop reads (`('set AWS')`).
   */
  feeds?: boolean;
  /** The folder it runs in (`Start-Process -WorkingDirectory`), as written; else where it is run. */
  dir?: string;
  /** True when it runs elevated (`Start-Process -Verb RunAs`). */
  elevated?: boolean;
  /**
   * True when it isn't all written out: `eval "$CMD"`, `iex $x`, `iex (Get-Content x)`, or what a
   * pipe hands `iex`. What runs is only known when it runs, so it asks unless what is written
   * only reads.
   */
  dynamic?: boolean;
  /** The variables set where it runs, when it runs in the shell that set them (`./variables`). */
  scope?: Scope;
  /**
   * The commands it runs, when they are given as words and not as one line (`find -exec rm {} ;`,
   * `npx rimraf x`): judged as they are, and `text` is not read.
   */
  commands?: SimpleCommand[];
}
