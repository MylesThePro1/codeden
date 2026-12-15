/**
 * How well the factory floor draws while it idles, chosen from what a frame costs. A busy
 * computer (agents, builds, other apps) gets fewer frames and fewer pixels instead of a
 * sluggish page; a free one goes back to full quality. The steps are deliberately asymmetric
 * (down in seconds, up only after a long calm) so the floor doesn't oscillate.
 */
export interface FloorQuality {
  /** Idle frames a second. */
  fps: number;
  /** Share of the display's pixel ratio to draw at. */
  dpr: number;
}

/** Full quality: the idle cap and the whole pixel ratio. */
export const FULL_QUALITY_TIER: FloorQuality = { fps: 30, dpr: 1 };
/** Best first: full quality, then two steps down for a busy computer. */
export const QUALITY_TIERS: readonly FloorQuality[] = [
  FULL_QUALITY_TIER,
  { fps: 20, dpr: 0.85 },
  { fps: 12, dpr: 0.75 },
];

/** The tier's quality, clamped to the list (full quality for anything out of range). */
export function tierQuality(tier: number): FloorQuality {
  return QUALITY_TIERS[tier] ?? FULL_QUALITY_TIER;
}

export interface QualityState {
  /** Index into QUALITY_TIERS. */
  tier: number;
  /** How long frames have been too slow, or fast enough to step back up, in ms. */
  slowFor: number;
  fastFor: number;
}

export const FULL_QUALITY: QualityState = { tier: 0, slowFor: 0, fastFor: 0 };

/** A frame costing more than this for 2 s steps the floor down. */
const SLOW_MS = 20;
const DOWN_AFTER_MS = 2_000;
/** A frame costing less than this for 8 s steps it back up one tier. */
const FAST_MS = 10;
const UP_AFTER_MS = 8_000;

/** The next quality state after a frame costing `costMs` and lasting `dtMs`. */
export function nextQuality(state: QualityState, costMs: number, dtMs: number): QualityState {
  const slowFor =
    state.tier < QUALITY_TIERS.length - 1 && costMs > SLOW_MS ? state.slowFor + dtMs : 0;
  const fastFor = state.tier > 0 && costMs < FAST_MS ? state.fastFor + dtMs : 0;
  if (slowFor >= DOWN_AFTER_MS) return { tier: state.tier + 1, slowFor: 0, fastFor: 0 };
  if (fastFor >= UP_AFTER_MS) return { tier: state.tier - 1, slowFor: 0, fastFor: 0 };
  return { tier: state.tier, slowFor, fastFor };
}
