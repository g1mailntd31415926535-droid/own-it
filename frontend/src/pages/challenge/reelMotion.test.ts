import { describe, expect, it } from "vitest";

// mirrors the motion curve in Reel.tsx (kept here to guard continuity and end position)
const a = 0.08;
const B = 1 / (1 + (5 * a) / (2 * (1 - a)));
const c = (5 * B) / (2 * a * (1 - a));
const ease = (t: number) => (t < a ? c * t * t : c * a * a + B * (1 - (1 - (t - a) / (1 - a)) ** 5));

describe("reel motion curve", () => {
  it("starts at 0, ends exactly at 1 (the pre-selected keyword) and never overshoots", () => {
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBeCloseTo(1, 12);
    let prev = 0;
    for (let i = 1; i <= 1000; i++) {
      const v = ease(i / 1000);
      expect(v).toBeGreaterThanOrEqual(prev);
      expect(v).toBeLessThanOrEqual(1 + 1e-12);
      prev = v;
    }
  });
  it("has continuous velocity where acceleration hands over to deceleration", () => {
    const h = 1e-6;
    const vIn = (ease(a) - ease(a - h)) / h;
    const vOut = (ease(a + h) - ease(a)) / h;
    expect(Math.abs(vIn - vOut) / vIn).toBeLessThan(1e-3);
  });
});
