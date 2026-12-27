/**
 * Driving the freecode desktop app through its own window, with Windows UI Automation. The app is
 * Electron and only exposes its accessibility tree when it is started with
 * `--force-renderer-accessibility` (see `app.ts`), so `isAccessible()` is false for an app that
 * was already running without that switch.
 *
 * The actual UI Automation calls live in a small persistent helper process (PowerShell +
 * `UIAutomationClient`, or a Node helper in tests). This module describes the labels we look for,
 * the states we detect, and a driver that talks to that helper over JSON lines.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

/** One row per control CodeDen drives. The value is the aria-label string in the installed app's
 *  interface files under `resources/app/dist`. Keep them all here so a missing label is one error. */
export const FREECODE_UI_LABELS = {
  messageBox: "Message",
  send: "Send",
  stop: "Stop",
  newChat: "New chat",
  chatList: "Chats",
  model: "Model",
  fullAccess: "Full access",
  signIn: "Sign in",
  allowAds: "Allow ads",
  usageLimit: "Usage limit",
  humanCheck: "Verify you are human",
} as const;

export type FreecodeUiLabel = keyof typeof FREECODE_UI_LABELS;

/** The top-level state of the app's window. */
export type UiState =
  | { kind: "chat" }
  | { kind: "signin"; reason: string }
  | { kind: "limit"; reason: string }
  | { kind: "ads"; reason: string }
  | { kind: "humancheck"; reason: string }
  | { kind: "inaccessible"; reason: string };

/** A handle to one chat in the app's sidebar. */
export type ChatHandle = string;

/** A result with an optional reason. */
export interface UiCheck {
  ok: boolean;
  reason?: string;
}

/** The boundary the driver calls through. */
export interface FreecodeUiHelper {
  /** Whether the app exposes its accessibility tree (launched with the switch). */
  isAccessible(): Promise<boolean>;
  /** The current top-level state of the app's window. */
  state(): Promise<UiState>;
  /** Create a new chat and return its handle. */
  newChat(): Promise<ChatHandle>;
  /** Find an earlier chat whose first message contains `jobId`, or null. */
  findChat(jobId: string): Promise<ChatHandle | null>;
  /** How many chats are open in the app. */
  chatCount(): Promise<number>;
  /** The model currently selected in the chat, or null when it can't be read. */
  currentModel(chat: ChatHandle): Promise<string | null>;
  /** Whether "Full access" is on. */
  fullAccessOn(chat: ChatHandle): Promise<boolean>;
  /** Put `text` into the message box (ValuePattern SetValue, or InvokePattern on the app's own control). */
  typeMessage(chat: ChatHandle, text: string): Promise<void>;
  /** Press Send (InvokePattern). */
  send(chat: ChatHandle): Promise<void>;
  /** Press Stop (InvokePattern). */
  stop(chat: ChatHandle): Promise<void>;
}

/** A driver over a helper, with the label table checked. */
export class FreecodeUiDriver {
  constructor(private readonly helper: FreecodeUiHelper) {}

  async isAccessible(): Promise<boolean> {
    return this.helper.isAccessible();
  }

  async state(): Promise<UiState> {
    if (!(await this.helper.isAccessible())) {
      return { kind: "inaccessible", reason: "Close freecode once; CodeDen will reopen it" };
    }
    return this.helper.state();
  }

  /** The label for one control, or a clear error when the table has no row for it. */
  async label(label: FreecodeUiLabel): Promise<string> {
    const value = FREECODE_UI_LABELS[label];
    if (!value) throw new Error(`Missing freecode UI label: ${label}`);
    return value;
  }

  async newChat(): Promise<ChatHandle> {
    const state = await this.state();
    if (state.kind !== "chat") throw new Error(state.reason ?? state.kind);
    return this.helper.newChat();
  }

  async findChat(jobId: string): Promise<ChatHandle | null> {
    return this.helper.findChat(jobId);
  }

  async chatCount(): Promise<number> {
    return this.helper.chatCount();
  }

  async checkModel(chat: ChatHandle, expected: string): Promise<UiCheck> {
    const actual = await this.helper.currentModel(chat);
    if (actual === null) return { ok: false, reason: `Couldn't read the model (looking for "${expected}")` };
    if (actual !== expected) return { ok: false, reason: `freecode's chat is on ${actual}, not ${expected}` };
    return { ok: true };
  }

  async checkFullAccess(chat: ChatHandle): Promise<UiCheck> {
    const on = await this.helper.fullAccessOn(chat);
    if (!on) return { ok: false, reason: "Turn on Full access in the freecode chat" };
    return { ok: true };
  }

  async typeMessage(chat: ChatHandle, text: string): Promise<void> {
    await this.label("messageBox");
    await this.helper.typeMessage(chat, text);
  }

  async send(chat: ChatHandle): Promise<void> {
    await this.label("send");
    await this.helper.send(chat);
  }

  async stop(chat: ChatHandle): Promise<void> {
    await this.label("stop");
    await this.helper.stop(chat);
  }
}

/** A helper that lives in a separate process and answers JSON-line requests. */
export class ProcessUiHelper implements FreecodeUiHelper {
  private proc: ChildProcess | undefined;
  private waiters: Array<(r: Record<string, unknown>) => void> = [];

  constructor(private readonly command: string, private readonly args: string[] = []) {}

  private ensure(): Promise<void> {
    if (this.proc) return Promise.resolve();
    return new Promise((resolve) => {
      const proc = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"] });
      this.proc = proc;
      resolve();
      const stdout = proc.stdout;
      if (stdout) {
        const rl = createInterface({ input: stdout });
        rl.on("line", (line) => {
          if (!line.trim()) return;
          const cb = this.waiters.shift();
          if (cb) {
            try {
              cb(JSON.parse(line) as Record<string, unknown>);
            } catch {
              // Ignore a response that isn't JSON.
            }
          }
        });
      }
      proc.on("exit", () => {
        this.proc = undefined;
      });
    });
  }

  private request(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      void this.ensure().then(() => {
        if (!this.proc || !this.proc.stdin) {
          resolve({ ok: false, error: "helper not running" });
          return;
        }
        this.waiters.push((r) => resolve(r));
        this.proc.stdin.write(JSON.stringify(payload) + "\n");
      });
    });
  }

  async isAccessible(): Promise<boolean> {
    const r = await this.request({ cmd: "isAccessible" });
    return r.ok === true && r.accessible === true;
  }

  async state(): Promise<UiState> {
    const r = await this.request({ cmd: "state" });
    const kind = String(r.state ?? "unknown");
    const reason = r.reason ? String(r.reason) : undefined;
    if (kind === "chat") return { kind: "chat" };
    if (kind === "signin") return { kind: "signin", reason: reason ?? "Sign in to freecode" };
    if (kind === "limit") return { kind: "limit", reason: reason ?? "Usage limit reached" };
    if (kind === "ads") return { kind: "ads", reason: reason ?? "Allow ads to continue" };
    if (kind === "humancheck") return { kind: "humancheck", reason: reason ?? "Verify you are human" };
    return { kind: "inaccessible", reason: reason ?? "freecode window not available" };
  }

  async newChat(): Promise<ChatHandle> {
    const r = await this.request({ cmd: "newChat" });
    if (r.ok !== true) throw new Error(String(r.error ?? "newChat failed"));
    return String(r.chat);
  }

  async findChat(jobId: string): Promise<ChatHandle | null> {
    const r = await this.request({ cmd: "findChat", jobId });
    if (r.chat === null || r.chat === undefined) return null;
    return String(r.chat);
  }

  async chatCount(): Promise<number> {
    const r = await this.request({ cmd: "chatCount" });
    return typeof r.count === "number" ? r.count : 0;
  }

  async currentModel(chat: ChatHandle): Promise<string | null> {
    const r = await this.request({ cmd: "currentModel", chat });
    if (r.model === null || r.model === undefined) return null;
    return String(r.model);
  }

  async fullAccessOn(chat: ChatHandle): Promise<boolean> {
    const r = await this.request({ cmd: "fullAccessOn", chat });
    return r.on === true;
  }

  async typeMessage(chat: ChatHandle, text: string): Promise<void> {
    const r = await this.request({ cmd: "typeMessage", chat, text });
    if (r.ok !== true) throw new Error(String(r.error ?? "typeMessage failed"));
  }

  async send(chat: ChatHandle): Promise<void> {
    const r = await this.request({ cmd: "send", chat });
    if (r.ok !== true) throw new Error(String(r.error ?? "send failed"));
  }

  async stop(chat: ChatHandle): Promise<void> {
    const r = await this.request({ cmd: "stop", chat });
    if (r.ok !== true) throw new Error(String(r.error ?? "stop failed"));
  }

  /** Send one more request to the helper, for tests and inspection. */
  async ask(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request(payload);
  }

  close(): void {
    try {
      this.proc?.kill();
    } catch {
      // ignore
    }
    this.proc = undefined;
  }
}
