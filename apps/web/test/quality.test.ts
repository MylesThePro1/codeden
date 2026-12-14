import { describe, expect, it } from "vitest";
import {
  DOWN_AFTER_MS,
  type FrameQuality,
  frameQuality,
  START_QUALITY,
  UP_AFTER_MS,
} from "../src/components/factory-view/floor/quality";

/** Feed frames of `ms` for `totalMs`, adding each frame's time to the tier's hold. */
function run(start: FrameQuality, ms: number, totalMs: number, moving = false): FrameQuality {
  let quality = start;
  for (let elapsed = 0; elapsed < totalMs; elapsed += ms)
    quality = frameQuality(ms, { ...quality, heldMs: quality.heldMs + ms }, moving);
  return quality;
}

describe("floor frame quality", () => {
  it("steps down only after two seconds of slow frames", () => {
    expect(run(START_QUALITY, 25, DOWN_AFTER_MS - 25).fps).toBe(30);
    const down = run(START_QUALITY, 25, DOWN_AFTER_MS + 25);
    expect(down.fps).toBe(20);
    expect(down.scale).toBeLessThan(1);
    // One tier at a time, and a single slow frame never drops it.
    expect(frameQuality(100, { ...down, heldMs: 0 }).fps).toBe(20);
  });

  it("steps up only after eight seconds of fast frames", () => {
    const slow: FrameQuality = { fps: 20, scale: 0.85, heldMs: 0 };
    expect(run(slow, 16, UP_AFTER_MS - 16).fps).toBe(20);
    expect(run(slow, 16, UP_AFTER_MS + 16).fps).toBe(30);
  });

  it("doesn't change tiers or keep a hold while the camera moves", () => {
    const held: FrameQuality = { fps: 30, scale: 1, heldMs: DOWN_AFTER_MS };
    expect(frameQuality(100, held, true)).toEqual({ fps: 30, scale: 1, heldMs: 0 });
    const slow: FrameQuality = { fps: 12, scale: 0.75, heldMs: UP_AFTER_MS };
    expect(frameQuality(5, slow, true).fps).toBe(12);
  });

  it("clamps the tiers to the supported rate and pixel ratio", () => {
    const slowest = run(START_QUALITY, 100, DOWN_AFTER_MS * 3 + 100);
    expect(slowest.fps).toBeGreaterThanOrEqual(8);
    expect(slowest.scale).toBeGreaterThanOrEqual(0.5);
    const fastest = run(slowest, 5, UP_AFTER_MS * 3);
    expect(fastest.fps).toBeLessThanOrEqual(30);
    expect(fastest.scale).toBeLessThanOrEqual(1);
  });
});
