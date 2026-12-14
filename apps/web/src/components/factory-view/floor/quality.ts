/**
 * The floor's adaptive frame quality (#8): when frames take long, draw less often and at a
 * lower pixel ratio instead of dropping frames; when the computer is fast again, climb back.
 * Pure, so the hysteresis is testable without WebGL. Nothing here is tuned to one machine:
 * the tiers come from measured frame time only.
 */

/** One quality tier: the idle frame cap and the renderer's pixel ratio scale. */
export interface Quality {
  fps: number;
  scale: number;
}

/** The current tier plus how long (ms) its frames have been judged. */
export interface FrameQuality extends Quality {
  heldMs: number;
}

/** Thresholds on the smoothed frame time, in order: ≤20 ms, ≤40 ms, slower. */
export const TIERS: readonly Quality[] = [
  { fps: 30, scale: 1 },
  { fps: 20, scale: 0.85 },
  { fps: 12, scale: 0.75 },
];
export const MIN_FPS = 8;
export const MAX_FPS = 30;
export const MIN_SCALE = 0.5;
export const MAX_SCALE = 1;
/** A tier steps down after this long of slow frames, and up after this long of fast ones. */
export const DOWN_AFTER_MS = 2_000;
export const UP_AFTER_MS = 8_000;

export const START_QUALITY: FrameQuality = { ...TIERS[0], heldMs: 0 } as FrameQuality;

const tierAt = (avgMs: number): number => {
  if (avgMs <= 20) return 0;
  if (avgMs <= 40) return 1;
  return 2;
};
const clamp = (tier: number): Quality => {
  const at = TIERS[Math.max(0, Math.min(TIERS.length - 1, tier))] as Quality;
  return {
    fps: Math.min(MAX_FPS, Math.max(MIN_FPS, at.fps)),
    scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, at.scale)),
  };
};
const indexOf = (current: Quality): number => {
  let best = 0;
  for (let i = 1; i < TIERS.length; i++) {
    if (
      Math.abs((TIERS[i] as Quality).fps - current.fps) <
      Math.abs((TIERS[best] as Quality).fps - current.fps)
    )
      best = i;
  }
  return best;
};

/**
 * The next tier for a smoothed frame time. `current.heldMs` is the time already spent judging
 * this tier; the caller adds the frame's delta before the call. One tier moves at a time, so a
 * single slow frame (a data update, a shader compile) can't drop the rate, and a camera move
 * never changes it: the hold resets and the move's frames are drawn at display rate anyway.
 */
export function frameQuality(avgMs: number, current: FrameQuality, moving = false): FrameQuality {
  const now = indexOf(current);
  if (moving) return { ...(TIERS[now] as Quality), heldMs: 0 };
  const target = tierAt(avgMs);
  if (target === now) return { ...(TIERS[now] as Quality), heldMs: 0 };
  const heldMs = current.heldMs;
  if (target > now) {
    if (heldMs < DOWN_AFTER_MS) return { ...(TIERS[now] as Quality), heldMs };
    return { ...clamp(now + 1), heldMs: 0 };
  }
  if (heldMs < UP_AFTER_MS) return { ...(TIERS[now] as Quality), heldMs };
  return { ...clamp(now - 1), heldMs: 0 };
}
