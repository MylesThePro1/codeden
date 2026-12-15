import { expect, test } from "vitest";
import { FrameQuality } from "@/components/factory-view/floor/quality";

const sample = (q: FrameQuality, ms: number, now: number, moving = false) =>
  q.sample(ms, now, moving);

test("starts at the full rate", () => {
  const q = new FrameQuality();
  expect(q.fps).toBe(30);
  expect(q.scale).toBe(1);
  expect(q.tier).toBe(0);
});

test("the first frames only warm the average", () => {
  const q = new FrameQuality();
  expect(sample(q, 100, 0)).toBe(false);
  expect(sample(q, 100, 16)).toBe(false);
  expect(q.averageMs).toBe(0);
});

test("a one-off slow frame does not lower the tier", () => {
  const q = new FrameQuality();
  sample(q, 16, 0);
  sample(q, 16, 16);
  sample(q, 90, 32);
  sample(q, 16, 48);
  sample(q, 16, 64);
  expect(q.tier).toBe(0);
  expect(q.fps).toBe(30);
});

test("sustained slow frames lower the tier, and fast ones raise it after the hold", () => {
  const q = new FrameQuality();
  let now = 0;
  const frames = (ms: number, until: number) => {
    let changed = false;
    for (; now < until; now += 16) changed = sample(q, ms, now) || changed;
    return changed;
  };
  expect(frames(50, 32)).toBe(false); // warmup
  expect(frames(50, 1_900)).toBe(false); // slow, but not for 2 s yet
  expect(frames(50, 2_100)).toBe(true); // 2 s of slow frames
  expect(q.tier).toBe(1);
  expect(q.fps).toBe(20);
  expect(q.scale).toBe(0.85);
  expect(frames(10, now + 7_000)).toBe(false); // fast, but not for 8 s yet
  expect(frames(10, now + 2_000)).toBe(true); // 8 s of fast frames
  expect(q.tier).toBe(0);
  expect(q.fps).toBe(30);
});

test("a moving camera never changes the tier", () => {
  const q = new FrameQuality();
  let now = 0;
  for (; now < 4_000; now += 16) sample(q, 60, now, true);
  expect(q.tier).toBe(0);
});

test("reset forgets the average but keeps the tier for the return", () => {
  const q = new FrameQuality();
  let now = 0;
  for (; now < 2_100; now += 16) sample(q, 50, now);
  expect(q.tier).toBe(1);
  q.reset();
  expect(q.tier).toBe(1);
  expect(q.averageMs).toBe(0);
});
