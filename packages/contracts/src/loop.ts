import { z } from "zod";
import { Timestamp } from "./common";

export const LOOP_DEFAULT_INTERVAL_MIN = 10;
export const LOOP_DEFAULT_MAX_RUNS = 100;
/** A loop ends this long after it started, whatever its interval. */
export const LOOP_MAX_AGE_MS = 24 * 60 * 60_000;
/** A loop ends after this many runs in a row that could not be sent. */
export const LOOP_MAX_FAILURES = 3;

/** A prompt CodeDen sends to one session again and again (`/loop`). */
export const SessionLoop = z.object({
  prompt: z.string(),
  intervalMin: z.int(),
  maxRuns: z.int(),
  runs: z.int(),
  startedAt: Timestamp,
  nextRunAt: Timestamp,
  /** The paid model the user named for this loop; without it only free models run. */
  paidModel: z.string().optional(),
  /** Runs in a row that could not be sent. */
  failures: z.int().optional(),
});
export type SessionLoop = z.infer<typeof SessionLoop>;

export const StartLoopRequest = z.object({
  prompt: z.string().trim().min(1).max(20_000),
  intervalMin: z.int().min(1).max(1_440).default(LOOP_DEFAULT_INTERVAL_MIN),
  maxRuns: z.int().min(1).max(1_000).default(LOOP_DEFAULT_MAX_RUNS),
  /** Lets the loop run on this paid model, and no other. */
  paidModel: z.string().trim().min(1).max(200).optional(),
});
export type StartLoopRequest = z.input<typeof StartLoopRequest>;

export const SessionLoopResponse = z.object({ loop: SessionLoop.nullable() });
export type SessionLoopResponse = z.infer<typeof SessionLoopResponse>;

export type LoopCommand =
  | { action: "start"; intervalMin: number; prompt: string; paidModel?: string }
  | { action: "stop" }
  | { action: "invalid"; message: string };

/** Parse `/loop [10m|2h] [--paid <model>] <prompt>` or `/loop stop`; null when the text is not that command. */
export function parseLoopCommand(text: string): LoopCommand | null {
  const match = /^\s*\/loop(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  const rest = (match[1] ?? "").trim();
  if (rest === "stop") return { action: "stop" };
  const usage = "Use /loop 10m <prompt>, /loop <prompt> or /loop stop.";
  const timed = /^(\d+(?:\.\d+)?)([smhd])(?:\s+|$)([\s\S]*)$/.exec(rest);
  let intervalMin = LOOP_DEFAULT_INTERVAL_MIN;
  let prompt = rest;
  if (timed) {
    intervalMin = Number(timed[1]) * { s: 1 / 60, m: 1, h: 60, d: 1_440 }[timed[2] as "s"];
    prompt = (timed[3] ?? "").trim();
    if (!Number.isInteger(intervalMin) || intervalMin < 1 || intervalMin > 1_440) {
      return { action: "invalid", message: "The interval is whole minutes, from 1m to 24h." };
    }
  }
  let paidModel: string | undefined;
  if (/^--paid(?:\s|$)/.test(prompt)) {
    const named = /^--paid\s+(\S+)\s+([\s\S]+)$/.exec(prompt);
    if (!named) return { action: "invalid", message: "Use /loop 10m --paid <model> <prompt>." };
    paidModel = named[1];
    prompt = named[2] ?? "";
  }
  if (!prompt) return { action: "invalid", message: usage };
  return { action: "start", intervalMin, prompt, ...(paidModel ? { paidModel } : {}) };
}
