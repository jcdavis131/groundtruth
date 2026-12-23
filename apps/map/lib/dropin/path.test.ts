import { describe, expect, it } from "vitest";
import { destination, haversine } from "@/lib/globe/geo";
import { divePath, Fall, type CameraView } from "./path";

const AUSTIN = { lat: 30.26826, lon: -97.74286 };
const SPACE: CameraView = { lat: 8, lon: -97.7, height: 9_500_000, heading: 0, pitch: -72 };

/** The camera a dive ends with: `h` above the ground, backed off so that the spot is in the middle. */
function end(spot: { lat: number; lon: number }, heading = 0, ground = 0, h = 300, pitch = -55): CameraView {
  const [lon, lat] = destination(spot.lat, spot.lon, (heading + 180) % 360, h / Math.tan((-pitch * Math.PI) / 180));
  return { lat, lon, height: ground + h, heading, pitch };
}

const near = (a: CameraView, b: CameraView) => {
  expect(haversine(a.lat, a.lon, b.lat, b.lon)).toBeLessThan(0.05);
  expect(Math.abs(a.height - b.height)).toBeLessThan(0.01);
  expect(Math.abs((((a.heading - b.heading) % 360) + 540) % 360 - 180)).toBeLessThan(1e-6);
  expect(a.pitch).toBeCloseTo(b.pitch, 6);
};

describe("the way down", () => {
  it.each([
    ["from space", SPACE, end(AUSTIN, 16), 0],
    ["from a city view", { lat: 30.2, lon: -97.8, height: 60_000, heading: 45, pitch: -80 }, end(AUSTIN, 45), 0],
    ["across the world, with the ground high up", { ...SPACE, lat: 40, height: 400_000 }, end({ lat: 27.7149, lon: 85.2903 }, 300, 1320), 1320],
    ["from right above", { ...end(AUSTIN), height: 5_000, pitch: -90 }, end(AUSTIN), 0],
    ["over the date line", { lat: 0, lon: 179, height: 2e6, heading: 10, pitch: -60 }, end({ lat: 1, lon: -178 }, 200), 0],
    ["from low over high ground", { lat: 39.7, lon: -105.2, height: 1_700, heading: 0, pitch: -30 }, end({ lat: 39.74, lon: -104.99 }, 0, 1_600), 1_600],
  ] as Array<[string, CameraView, CameraView, number]>)("starts and ends exactly where it should %s, with no jump in between", (_, from, to, ground) => {
    const path = divePath(from, to, ground);
    near(path.pose(0), from);
    near(path.pose(1), to);
    let last = path.pose(0);
    for (let i = 1; i <= 2000; i++) {
      const p = path.pose(i / 2000);
      expect([p.lat, p.lon, p.height, p.heading, p.pitch].every(Number.isFinite)).toBe(true);
      expect(p.pitch).toBeGreaterThanOrEqual(-90);
      expect(p.pitch).toBeLessThanOrEqual(0);
      const above = Math.max(30, Math.min(last.height, p.height) - ground);
      // Nothing moves faster over the screen than a small part of it per step.
      expect(haversine(last.lat, last.lon, p.lat, p.lon) / above).toBeLessThan(0.08);
      expect(Math.abs(p.height - last.height) / above).toBeLessThan(0.03);
      expect(Math.abs(p.pitch - last.pitch)).toBeLessThan(0.6);
      last = p;
    }
  });

  it("only ever goes down when the spot is already in view, and climbs first when it is far away", () => {
    const from = { lat: 30.2, lon: -97.8, height: 60_000, heading: 45, pitch: -80 };
    const straight = divePath(from, end(AUSTIN, 45), 0);
    for (let i = 1; i <= 200; i++) expect(straight.pose(i / 200).height).toBeLessThan(straight.pose((i - 1) / 200).height);
    const far = divePath({ ...from, height: 2_000 }, end({ lat: 48.857, lon: 2.3414 }), 0);
    expect(Math.max(...Array.from({ length: 200 }, (_, i) => far.pose(i / 200).height))).toBeGreaterThan(1e6);
  });

  it("brings the spot to the middle of the view well before the end and keeps it there", () => {
    const path = divePath(SPACE, end(AUSTIN, 0), 0);
    for (const t of [0.6, 0.8, 0.95, 1]) {
      const p = path.pose(t);
      const ahead = p.height / Math.tan((-p.pitch * Math.PI) / 180);
      const [lon, lat] = destination(p.lat, p.lon, p.heading, ahead);
      expect(haversine(lat, lon, AUSTIN.lat, AUSTIN.lon) / p.height).toBeLessThan(0.25);
    }
  });

  it("takes a better ground height on the way without a jump and lands at the same height above it", () => {
    const path = divePath(SPACE, end(AUSTIN), 0);
    const before = path.pose(0.7);
    path.raise(150, 0.7);
    near(path.pose(0.7), before);
    expect(path.pose(1).height).toBeCloseTo(450, 6);
    path.raise(140, 0.8);
    expect(path.pose(1).height).toBeCloseTo(440, 6);
  });
});

describe("the fall", () => {
  const run = (fall: Fall, seconds: number, ready: (t: number) => boolean) => {
    const seen: number[] = [];
    for (let t = 0; t < seconds; t += 1 / 60) {
      seen.push(fall.step(1 / 60, ready(t)));
      if (fall.landed) return { t, seen };
    }
    return { t: Infinity, seen };
  };
  const space = () => new Fall(divePath(SPACE, end(AUSTIN), 0));

  it("takes a few seconds from space and less from low down", () => {
    const high = run(space(), 30, () => true).t;
    const low = run(new Fall(divePath({ ...SPACE, lat: 30.2, height: 5_000 }, end(AUSTIN), 0)), 30, () => true).t;
    expect(high).toBeGreaterThan(4);
    expect(high).toBeLessThan(8);
    expect(low).toBeLessThan(high);
    expect(low).toBeGreaterThan(1.5);
  });

  it("never goes back and never jerks", () => {
    for (const ready of [() => true, () => false, (t: number) => t > 9]) {
      const { seen } = run(space(), 14, ready);
      for (let i = 2; i < seen.length; i++) {
        expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
        expect(Math.abs(seen[i] - 2 * seen[i - 1] + seen[i - 2])).toBeLessThan(0.0004);
      }
    }
  });

  it("glides on slowly, always moving, while the city is late, and lands soon after it comes", () => {
    const fall = space();
    const { seen, t } = run(fall, 12, () => false);
    expect(t).toBe(Infinity);
    expect(fall.holding).toBe(true);
    const at = (s: number) => seen[Math.round(s * 60)];
    expect(at(11.9)).toBeGreaterThan(at(10));
    expect(at(11.9) - at(10)).toBeLessThan(0.02);
    const rest = run(fall, 10, () => true).t;
    expect(rest).toBeGreaterThan(0.4);
    expect(rest).toBeLessThan(2.5);
    expect(fall.holding).toBe(false);
  });

  it("comes in still moving, so the city page takes over a fall and not a stop", () => {
    const fall = space();
    const { seen } = run(fall, 30, () => true);
    expect(seen.at(-1)).toBe(1);
    expect(fall.speed).toBeGreaterThan(0.05);
  });

  it("a long pause between two frames is not a jump", () => {
    const fall = space();
    fall.step(1 / 60, true);
    const a = fall.step(1 / 60, true);
    expect(fall.step(30, true) - a).toBeLessThan(0.05);
  });
});
