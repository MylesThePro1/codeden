/**
 * How hard the floor draws (#8): frame-time tiers with hysteresis, so a busy computer gets a
 * lower idle frame rate and pixel ratio instead of dropping frames, and a fast one gets the full
 * rate back. Pure, so the stage only has to apply what `sample()` decides. The tiers are absolute
 * milliseconds, not tuned for one laptop: any computer that can't hold a frame under 20 ms drops
 * one step, and any that can hold one under 20 ms for long enough climbs back.
 */

export interface FloorTier {
  /** Idle frames per second. */
  fps: number;
  /** Renderer pixel ratio multiplier. */
  scale: number;
  /** Average frame time above this is too slow for the tier. */
  maxMs: number;
}

export const FLOOR_TIERS: readonly FloorTier[] = [
  { fps: 30, scale: 1, maxMs: 20 },
  { fps: 20, scale: 0.85, maxMs: 40 },
  { fps: 12, scale: 0.75, maxMs: Number.POSITIVE_INFINITY },
];

/** Frames must stay slow this long before dropping a tier, and fast this long before raising one. */
const DOWN_MS = 2_000;
const UP_MS = 8_000;
/** The first frames after a start or a hidden tab include uploads and are not representative. */
const WARMUP_FRAMES = 2;
const MIN_FPS = 8;
const MAX_FPS = 30;
const MIN_SCALE = 0.5;
const MAX_SCALE = 1;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export class FrameQuality {
  tier = 0;
  private average = 0;
  private warmup = 0;
  private slowSince: number | null = null;
  private fastSince: number | null = null;

  /** The smoothed frame time in ms, 0 until the first frames were sampled. */
  get averageMs(): number {
    return this.average;
  }

  /** The idle frame rate cap for the current tier. */
  get fps(): number {
    return clamp(FLOOR_TIERS[this.tier]?.fps ?? MAX_FPS, MIN_FPS, MAX_FPS);
  }

  /** The pixel ratio multiplier for the current tier. */
  get scale(): number {
    return clamp(FLOOR_TIERS[this.tier]?.scale ?? MAX_SCALE, MIN_SCALE, MAX_SCALE);
  }

  /** Forget the frame history (the tab was hidden); the tier is kept for the return. */
  reset(): void {
    this.average = 0;
    this.warmup = 0;
    this.slowSince = null;
    this.fastSince = null;
  }

  /**
   * Adds a frame's time. Returns true when the tier changed and the stage must apply it.
   * `moving` (the camera or a storey is moving) neither raises nor lowers the tier: those frames
   * are drawn every display frame and don't say what the idle rate costs.
   */
  sample(ms: number, now: number, moving: boolean): boolean {
    if (this.warmup < WARMUP_FRAMES) {
      this.warmup += 1;
      return false;
    }
    this.average = this.average ? this.average * 0.9 + ms * 0.1 : ms;
    if (moving) {
      this.slowSince = null;
      this.fastSince = null;
      return false;
    }
    const tier = FLOOR_TIERS[this.tier] as FloorTier;
    if (this.average > tier.maxMs) {
      this.fastSince = null;
      this.slowSince ??= now;
      if (now - this.slowSince >= DOWN_MS && this.tier < FLOOR_TIERS.length - 1) {
        this.tier += 1;
        this.slowSince = null;
        return true;
      }
    } else if (this.tier > 0 && this.average <= (FLOOR_TIERS[this.tier - 1] as FloorTier).maxMs) {
      this.slowSince = null;
      this.fastSince ??= now;
      if (now - this.fastSince >= UP_MS) {
        this.tier -= 1;
        this.fastSince = null;
        return true;
      }
    } else {
      this.slowSince = null;
      this.fastSince = null;
    }
    return false;
  }
}
