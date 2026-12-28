import { setTimeout as delay } from "node:timers/promises";
import { AsyncQueue } from "../async-queue";

/** How long a process told with Ctrl+C has to quit by itself before it is ended harder. */
export const POLITE_MS = 3_000;

/** The part of a PTY a polite stop needs: write into it and know when it closed. */
export interface PoliteStopTarget {
  write(data: string): void;
  exited(): boolean;
}

/**
 * Sends Ctrl+C (byte 0x03) through the terminal, gives the process `POLITE_MS` to quit by
 * itself, and only then ends the process tree (`kill`, normally the existing `killTree`). A
 * CLI that traps Ctrl+C interrupts what it runs before quitting; a process ended harder
 * cannot be asked, so whatever ran behind it may still be going. True when the Ctrl+C alone
 * was enough, and false when there was no terminal to write into or the kill had to follow.
 */
export async function politeStop(
  target: PoliteStopTarget | undefined,
  kill: () => void,
  politeMs: number = POLITE_MS,
): Promise<boolean> {
  if (!target) {
    kill();
    return false;
  }
  try {
    target.write("\x03");
  } catch {
    kill();
    return false;
  }
  const until = Date.now() + politeMs;
  while (!target.exited() && Date.now() < until) await delay(25);
  if (target.exited()) return true;
  kill();
  return false;
}

/**
 * Feeds one PTY's output lines, `\r` stripped, through its close. Line breaks are the terminal's
 * own (`\r\n`); a last line without one still comes when it closes.
 */
export function ptyLines(term: PtyProcess): AsyncQueue<string> {
  const lines = new AsyncQueue<string>();
  let buffer = "";
  term.onData((data) => {
    buffer += data;
    let at = buffer.indexOf("\n");
    while (at >= 0) {
      lines.push(buffer.slice(0, at).replace(/\r$/, ""));
      buffer = buffer.slice(at + 1);
      at = buffer.indexOf("\n");
    }
  });
  term.onExit(() => {
    if (buffer) lines.push(buffer.replace(/\r$/, ""));
    lines.close();
  });
  return lines;
}

/** The part of node-pty an adapter uses; the runner owns the native module and passes it in. */
export interface PtyProcess {
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (event: { exitCode: number }) => void): unknown;
  write(data: string): void;
  kill(): void;
}

export interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
    },
  ): PtyProcess;
}
