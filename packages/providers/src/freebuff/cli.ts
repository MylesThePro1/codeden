import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentEnv } from "../util/agent-env";
import { pause } from "../util/pacer";
import type { PtyModule, PtyProcess } from "../util/pty";
import { adsOn, plainScreen } from "./screen";

/** Shown in Freebuff's message box once it takes input. */
const READY = "Enter a coding task";
/** Enough of the terminal's output for the ads of a long turn. */
const KEEP = 400_000;

export interface FreebuffCliTimings {
  /** Max wait for the message box. */
  readyMs: number;
  /** Pause around typing, so the app takes the text and the Enter apart. */
  settleMs: number;
}

export const FREEBUFF_CLI_TIMINGS: FreebuffCliTimings = { readyMs: 90_000, settleMs: 2_000 };

/** Where Freebuff's CLI keeps its program and chats. */
export function freebuffCliHome(): string {
  return join(homedir(), ".config", "manicode");
}

/** The CLI's own program, which its npm launcher downloads on first use. */
export function findFreebuffCli(home = freebuffCliHome()): string | null {
  const exe = join(home, process.platform === "win32" ? "freebuff.exe" : "freebuff");
  return existsSync(exe) ? exe : null;
}

/** The CLI's own version as its installer records it, or null when nothing is installed. */
export function freebuffCliVersion(home = freebuffCliHome()): string | null {
  try {
    const meta = JSON.parse(readFileSync(join(home, "freebuff-metadata.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof meta.version === "string" && meta.version.trim() ? meta.version.trim() : null;
  } catch {
    return null;
  }
}

/** One run of Freebuff's own CLI, in a terminal CodeDen types the message into. */
export class FreebuffCli {
  private readonly pty: PtyProcess;
  private raw = "";
  private over = false;

  constructor(
    module: PtyModule,
    exe: string,
    cwd: string,
    chat: string | undefined,
    private readonly timings: FreebuffCliTimings,
  ) {
    this.pty = module.spawn(exe, ["--cwd", cwd, ...(chat ? ["--continue", chat] : [])], {
      name: "xterm-256color",
      cols: 120,
      rows: 45,
      cwd,
      env: agentEnv(),
    });
    this.pty.onData((data) => {
      this.raw = (this.raw + data).slice(-KEEP);
    });
    this.pty.onExit(() => {
      this.over = true;
    });
  }

  get exited(): boolean {
    return this.over;
  }

  /** Type the message once the app is ready for it. Resolves false when it never was. */
  async send(message: string, signal: AbortSignal): Promise<boolean> {
    const until = Date.now() + this.timings.readyMs;
    while (!plainScreen(this.raw).includes(READY)) {
      if (this.over || signal.aborted || Date.now() > until) return false;
      await pause(200, signal);
    }
    await pause(this.timings.settleMs, signal);
    if (this.over || signal.aborted) return false;
    // A bracketed paste keeps the message's line breaks from sending it in pieces.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they would end the paste early
    const text = message.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
    this.pty.write(`\x1b[200~${text}\x1b[201~`);
    await pause(this.timings.settleMs, signal);
    if (this.over || signal.aborted) return false;
    this.pty.write("\r");
    return true;
  }

  ads(): string[] {
    return adsOn(plainScreen(this.raw));
  }

  /** The end of what the terminal shows, to say why nothing happened. */
  lastLines(): string {
    const lines = plainScreen(this.raw)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /[a-z]{3}/i.test(l));
    return [...new Set(lines)].slice(-6).join(" / ").slice(-500);
  }

  stop(): void {
    if (this.over) return;
    try {
      this.pty.kill();
    } catch {
      // it ended in the meantime
    }
  }
}
