import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentEnv } from "../util/agent-env";
import { pause } from "../util/pacer";
import type { PtyModule, PtyProcess } from "../util/pty";
import { type MenuModel, type MenuScreen, modelIdForName, parseMenuScreen } from "./menu";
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
  /** Max wait for the /model menu to open. */
  menuMs: number;
  /** Pause after each menu key, so the app draws the row it moved to. */
  pressMs: number;
  /** Max wait for the composer back after a pick. */
  closeMs: number;
}

export const FREEBUFF_CLI_TIMINGS: FreebuffCliTimings = {
  readyMs: 90_000,
  settleMs: 2_000,
  menuMs: 30_000,
  pressMs: 1_500,
  closeMs: 8_000,
};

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

/** Why a model pick through the menu didn't happen. */
export type MenuPickFailure = "unopened" | "empty" | "unreachable";

/** The screen markers Freebuff's admission flow puts up when a send can't go out. */
const ADMISSION_MARKERS: { kind: "no_hours" | "confirm"; pattern: RegExp }[] = [
  { kind: "no_hours", pattern: /Not enough hours for/ },
  {
    kind: "confirm",
    pattern: /This ends your current model session|from your wallet|may spend wallet hours/,
  },
];

/** One run of Freebuff's own CLI, in a terminal CodeDen types the message into. */
export class FreebuffCli {
  private readonly pty: PtyProcess;
  private raw = "";
  private over = false;
  /** The row the menu had focused when it was last opened, before any arrow was pressed. */
  private openedOn: string | undefined;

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

  /** Where the terminal's text starts now, for reading what comes after. */
  mark(): number {
    return this.raw.length;
  }

  /** The screen as plain lines, from a mark to the end. */
  screenSince(mark: number): string {
    return plainScreen(this.raw.slice(mark));
  }

  /** Wait for the message box, without typing. False when it never came. */
  async waitReady(signal: AbortSignal): Promise<boolean> {
    const until = Date.now() + this.timings.readyMs;
    while (!plainScreen(this.raw).includes(READY)) {
      if (this.over || signal.aborted || Date.now() > until) return false;
      await pause(200, signal);
    }
    await pause(this.timings.settleMs, signal);
    return !this.over && !signal.aborted;
  }

  /** Wait until the terminal drew something new. False when it stayed quiet. */
  private async waitForGrowth(mark: number, ms: number, signal: AbortSignal): Promise<boolean> {
    const until = Date.now() + ms;
    while (this.raw.length <= mark) {
      if (this.over || signal.aborted || Date.now() > until) return false;
      await pause(100, signal);
    }
    return true;
  }

  /** Open Freebuff's own /model menu. True when its key hint showed up. */
  async openMenu(signal: AbortSignal): Promise<boolean> {
    const mark = this.mark();
    this.pty.write("/model\r");
    const until = Date.now() + this.timings.menuMs;
    for (;;) {
      if (parseMenuScreen(this.screenSince(mark)).open) return true;
      if (this.over || signal.aborted || Date.now() > until) return false;
      await pause(200, signal);
    }
  }

  /**
   * Walk the menu a full turn and read every row it showed, without picking anything. The
   * list comes from the CLI's own drawing: rows already on screen are read directly, and
   * arrowing down paints each row below the fold as it scrolls into view. Null when the
   * menu never opened or showed nothing.
   */
  async readMenu(signal: AbortSignal): Promise<MenuModel[] | null> {
    this.openedOn = undefined;
    const from = this.mark();
    if (!(await this.openMenu(signal))) return null;
    const menu = await this.demandMenu(from, signal);
    if (!menu) return null;
    this.openedOn = menu.models.find((m) => m.selected)?.name;
    const ordered = menu.models;
    let focus = Math.max(
      0,
      ordered.findIndex((m) => m.selected),
    );
    for (let presses = 0, quiet = 0; presses < 80; presses++) {
      if (presses >= ordered.length + 4 && quiet >= 3) break;
      const mark = this.mark();
      this.pty.write("\x1b[B");
      focus = (focus + 1) % (ordered.length + 1);
      await this.waitForGrowth(mark, this.timings.pressMs, signal);
      const next = parseMenuScreen(this.screenSince(mark));
      const drawn = next.models;
      let found = false;
      for (const model of drawn) {
        if (!ordered.some((m) => m.name === model.name)) {
          ordered.push(model);
          found = true;
        } else if (model.selected) found = true;
      }
      // The row the arrow landed on, when scrolling painted it with its focus arrow.
      const picked = drawn.find((m) => m.selected);
      if (picked) {
        const at = ordered.findIndex((m) => m.name === picked.name);
        if (at >= 0) focus = at;
      }
      quiet = found || picked ? 0 : quiet + 1;
    }
    return ordered.length > 0 ? ordered : null;
  }

  /** The model the menu showed as selected when `readMenu` last opened it, by its menu name. */
  get selectedAtOpen(): string | undefined {
    return this.openedOn;
  }

  /**
   * Pick one model through the menu, the way a person does: open it, arrow to the row whose
   * name CodeDen's model id names, Enter. The pick is only Freebuff's own preference —
   * spending happens later, on Freebuff's send-time admission, whose questions stay on
   * screen for the user. Nothing is typed beyond the menu keys.
   */
  async chooseModel(
    modelId: string,
    signal: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; reason: MenuPickFailure; menu: MenuScreen }> {
    const from = this.mark();
    if (!(await this.openMenu(signal)))
      return { ok: false, reason: "unopened", menu: parseMenuScreen(this.screenSince(from)) };
    const menu = await this.demandMenu(from, signal);
    if (!menu || menu.models.length === 0)
      return { ok: false, reason: "empty", menu: menu ?? parseMenuScreen(this.screenSince(from)) };
    const ordered = menu.models;
    let focus = Math.max(
      0,
      ordered.findIndex((m) => m.selected),
    );
    for (let presses = 0; presses <= ordered.length + 8; presses++) {
      const here = ordered[focus];
      if (here && modelIdForName(here.name) === modelId) {
        this.pty.write("\r");
        await this.waitClosed(signal);
        return { ok: true };
      }
      const mark = this.mark();
      this.pty.write("\x1b[B");
      focus = (focus + 1) % (ordered.length + 1);
      if (focus === ordered.length) continue; // the toggle holds focus; arrows wrap past it
      await this.waitForGrowth(mark, this.timings.pressMs, signal);
      const drawn = parseMenuScreen(this.screenSince(mark)).models;
      const picked = drawn.find((m) => m.selected);
      for (const model of drawn)
        if (!ordered.some((m) => m.name === model.name)) ordered.push(model);
      if (picked) {
        const at = ordered.findIndex((m) => m.name === picked.name);
        if (at >= 0) focus = at;
      }
    }
    return { ok: false, reason: "unreachable", menu: { ...menu, models: ordered } };
  }

  /** The first read of the menu, waiting a little for the list still being drawn. */
  private async demandMenu(from: number, signal: AbortSignal): Promise<MenuScreen | null> {
    let menu = parseMenuScreen(this.screenSince(from));
    for (let tries = 0; menu.models.length === 0 && tries < 20; tries++) {
      const mark = this.mark();
      if (!(await this.waitForGrowth(mark, 500, signal))) break;
      menu = parseMenuScreen(this.screenSince(from));
    }
    return menu.models.length > 0 || menu.open ? menu : null;
  }

  /** Give the composer back after a pick: a fresh message box at best, a pause at worst. */
  private async waitClosed(signal: AbortSignal): Promise<void> {
    const mark = this.mark();
    const until = Date.now() + this.timings.closeMs;
    while (Date.now() < until) {
      if (this.screenSince(mark).includes(READY)) {
        await pause(this.timings.settleMs, signal);
        return;
      }
      if (this.over || signal.aborted) return;
      await pause(200, signal);
    }
    await pause(this.timings.settleMs, signal);
  }

  /**
   * What Freebuff's admission flow is holding on screen since the message was sent, when it
   * can't go out: the account has no hours for the picked model, or Freebuff is asking
   * before it spends any. Undefined while the send looks ordinary.
   */
  admissionProblem(): { kind: "no_hours" | "confirm"; line: string } | undefined {
    const lines = plainScreen(this.raw).split("\n");
    for (const { kind, pattern } of ADMISSION_MARKERS) {
      const line = lines.find((l) => pattern.test(l));
      if (line) return { kind, line: line.trim() };
    }
    return undefined;
  }

  /** Type the message once the app is ready for it. Resolves false when it never was. */
  async send(message: string, signal: AbortSignal): Promise<boolean> {
    if (!(await this.waitReady(signal))) return false;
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
