import { describe, expect, it } from "vitest";
import { MAX_PITCH, Pool, aim, createGallop, createTurn, cssPose, ease, giftAt, placeAt, pose, seeded, spring, stand } from "./fx";

it("the same seed gives the same night", () => {
  const [a, b, c] = [seeded(7), seeded(7), seeded(8)];
  const run = (r: () => number) => Array.from({ length: 50 }, r);
  const first = run(a);
  expect(run(b)).toEqual(first);
  expect(run(c)).not.toEqual(first);
  expect(first.every((x) => x >= 0 && x < 1)).toBe(true);
  expect(first.reduce((s, x) => s + x, 0) / 50).toBeCloseTo(0.5, 0);
});

describe("the spring under the sleigh", () => {
  const settle = (dt: number) => {
    const s = { x: 0, v: 0 };
    let top = 0;
    for (let t = 0; t < 4; t += dt) { spring(s, 1, dt, 1.2, 0.45); top = Math.max(top, s.x); }
    return { x: s.x, top };
  };
  it("comes to rest where it should, with a little overshoot", () => {
    const { x, top } = settle(1 / 60);
    expect(x).toBeCloseTo(1, 2);
    expect(top).toBeGreaterThan(1.03);
    expect(top).toBeLessThan(1.4);
  });
  it("does the same at 20 and at 120 frames a second, and survives a long pause", () => {
    expect(settle(1 / 20).top).toBeCloseTo(settle(1 / 120).top, 1);
    const s = { x: 5, v: 40 };
    spring(s, 0, 3, 1.2, 0.45);
    expect(Math.abs(s.x)).toBeLessThan(6);
  });
});

describe("where his nose points", () => {
  it("up when he flies up the screen, down when down, never past the limit", () => {
    expect(aim(-10, 0, true)).toEqual({ west: true, pitch: 0 });
    expect(aim(-10, -10, true).pitch).toBeGreaterThan(0.1);
    expect(aim(10, 10, true)).toMatchObject({ west: false });
    expect(aim(10, 10, true).pitch).toBeLessThan(-0.1);
    expect(aim(0.01, -500, true).pitch).toBeCloseTo(MAX_PITCH);
    expect((MAX_PITCH * 180) / Math.PI).toBeCloseTo(10);
  });
  it("does not turn round for a way that is almost straight up, or for none", () => {
    expect(aim(3, -100, true).west).toBe(true);
    expect(aim(-3, -100, false).west).toBe(false);
    expect(aim(0, 0, false)).toEqual({ west: false, pitch: 0 });
  });
});

it("turns round in 0.7 seconds through a thin profile, without a jump and never quite flat", () => {
  const turn = createTurn(true);
  expect(turn.step(true, 1 / 60)).toBe(1);
  let was = 1;
  let thin = 1;
  let n = 0;
  while (was > -1 && n < 200) {
    const now = turn.step(false, 1 / 60);
    expect(now).toBeLessThanOrEqual(was);
    if (Math.sign(now) === Math.sign(was)) expect(was - now).toBeLessThan(0.16);
    thin = Math.min(thin, Math.abs(now));
    was = now;
    n++;
  }
  expect(n / 60).toBeCloseTo(0.7, 1);
  expect(thin).toBeGreaterThanOrEqual(0.05);
  expect(thin).toBeLessThan(0.2);
  expect(createTurn(false).step(false, 1 / 60)).toBe(-1);
});

it("the gallop slows to half without a jump and stays inside the loop", () => {
  const g = createGallop(24, 30);
  for (let i = 0; i < 60; i++) g.step(1, 1 / 60);
  expect(g.speed()).toBeCloseTo(1, 2);
  let was = g.speed();
  for (let i = 0; i < 240; i++) {
    const f = g.step(0.5, 1 / 60);
    expect(Number.isInteger(f) && f >= 0 && f < 24).toBe(true);
    expect(was - g.speed()).toBeLessThan(0.03);
    was = g.speed();
  }
  expect(was).toBeCloseTo(0.5, 2);
  expect(g.step(1, 100)).toBeLessThan(24);
});

describe("star dust", () => {
  it("reuses its places and forgets the oldest when full", () => {
    const p = new Pool(4);
    for (let i = 0; i < 6; i++) p.add(i, 0, 1, 0, 1, 2, 0, 0);
    expect(p.alive()).toBe(4);
    p.step(0.5, 0, 0);
    expect(p.x[0]).toBeCloseTo(4.5);
    expect(p.fade(0)).toBeGreaterThan(0);
    p.step(0.6, 0, 0);
    expect([p.alive(), p.fade(0)]).toEqual([0, 0]);
  });
  it("falls, slows down and fades in and out", () => {
    const p = new Pool(1);
    p.add(0, 0, 100, 0, 2, 2, 0, 0);
    expect(p.fade(0)).toBe(0);
    for (let i = 0; i < 60; i++) p.step(1 / 60, 20, 1);
    expect(p.y[0]).toBeGreaterThan(5);
    expect(p.vx[0]).toBeLessThan(50);
    expect(p.fade(0)).toBeGreaterThan(0.3);
  });
});

it("a present leaves the sleigh, hops, and lands small on the place", () => {
  const out = { x: 0, y: 0, scale: 0, alpha: 0 };
  expect({ ...giftAt(0, 10, -80, 4, 0, out) }).toMatchObject({ x: 10, y: -80, alpha: 0 });
  expect(giftAt(0.12, 10, -80, 4, 0, out).y).toBeLessThan(-80);
  expect(giftAt(0.5, 10, -80, 4, 0, out).alpha).toBe(1);
  expect(giftAt(1, 10, -80, 4, 0, out)).toEqual({ x: 4, y: 0, scale: expect.closeTo(0.15), alpha: 0 });
});

describe("how the team stands, for the picture and for the finger", () => {
  const level = () => ({ a: 1, b: 0, c: 0, d: 1, lift: 0 });
  const at = (p: ReturnType<typeof level>, x: number, y: number) => [p.a * x + p.c * y, p.b * x + p.d * y - p.lift];
  /** Rudolph's nose from the anchor, in widths of the team. */
  const nose = [-0.69, -0.35] as const;
  const up = (10 * Math.PI) / 180;

  it("lifts him, raises Rudolph with his nose up and lowers him with it down", () => {
    expect(at(pose(1, 0, 0.17, level()), ...nose)).toEqual([-0.69, expect.closeTo(-0.52)]);
    expect(at(pose(1, up, 0.17, level()), ...nose)[1]).toBeCloseTo(-0.52 - 0.69 * Math.sin(up) + 0.35 * (1 - Math.cos(up)));
    expect(at(pose(1, -up, 0.17, level()), ...nose)[1]).toBeGreaterThan(-0.52);
    expect(at(pose(-0.4, up, 0.1, level()), 0, 0)).toEqual([expect.closeTo(0), -0.1]);
  });
  it("east is the mirror of west, just as high, also in the middle of the turn", () => {
    for (const tilt of [-up, 0, up]) for (const side of [1, 0.3]) {
      const [west, east] = [at(pose(side, tilt, 0.17, level()), ...nose), at(pose(-side, tilt, 0.17, level()), ...nose)];
      expect(east).toEqual([expect.closeTo(-west[0]), expect.closeTo(west[1])]);
    }
  });
  it("the style sheet moves the button just as the canvas moves the picture", () => {
    const high = 0.54;
    for (const [side, tilt, lift] of [[1, up, 0.17], [-1, up, 0.17], [-0.06, -up, 0.1], [1, 0, 0]]) {
      const p = pose(side, tilt, lift, level());
      const css = cssPose(p, high);
      const [, rise, a, b, c, d] = /^translateY\((\S+)%\) matrix\((\S+), (\S+), (\S+), (\S+), 0, 0\)$/.exec(css)!.map(Number);
      const shown = [a * nose[0] + c * nose[1], b * nose[0] + d * nose[1] + (rise / 100) * high];
      expect(shown).toEqual(at(p, ...nose).map((v) => expect.closeTo(v, 3)));
      expect(css).not.toContain("e-");
    }
  });
});

describe("room for the card and for Rudolph", () => {
  const y = (h: number, cardTop: number, santa: number) => placeAt({ w: 1366, h }, cardTop, santa, 0.78, true).y;
  it("keeps the place in the middle when it is free, else just above the card, but never pushes Santa off the top", () => {
    expect(y(768, 484, 430)).toBe(384);
    expect(y(548, 248, 317)).toBe(220);
    expect(y(664, 200, 330)).toBeCloseTo(0.62 * 330);
  });
  it("moves aside on a phone so that the whole team is seen, to either side", () => {
    const x = (w: number, santa: number, west: boolean) => placeAt({ w, h: 664 }, 364, santa, 0.78, west).x;
    expect([x(1366, 430, true), x(1366, 430, false)]).toEqual([683, 683]);
    expect(x(390, 330, true)).toBeCloseTo(0.78 * 330 + 22);
    expect(x(390, 330, false)).toBeCloseTo(390 - 0.78 * 330 - 22);
  });
  it.each([[-6, 53, 72, 54], [-6, 53, -72, 0], [179.5, -17, 72, 54], [30, 62, -90, 120], [-97, 30, 0, 0]])(
    "the camera for (%d, %d) puts the place %d px right and %d px up", (lon, lat, right, up) => {
      const [height, fovy, screen, R, D] = [3_200_000, Math.PI / 3, 664, 6_371_000, Math.PI / 180];
      const [cLon, cLat] = stand(lon, lat, right, up, screen, height, fovy);
      const [p, c, d] = [lat * D, cLat * D, (lon - cLon) * D];
      const east = R * Math.cos(p) * Math.sin(d);
      const north = R * (Math.cos(c) * Math.sin(p) - Math.sin(c) * Math.cos(p) * Math.cos(d));
      const depth = R + height - R * (Math.sin(c) * Math.sin(p) + Math.cos(c) * Math.cos(p) * Math.cos(d));
      const f = screen / 2 / Math.tan(fovy / 2);
      expect((east / depth) * f).toBeCloseTo(right, 0);
      expect((north / depth) * f).toBeCloseTo(up, 0);
      expect(Math.abs(cLon)).toBeLessThanOrEqual(180);
    });
});

it("ease runs from 0 to 1 and is flat at both ends", () => {
  expect([ease(-1), ease(0), ease(0.5), ease(1), ease(2)]).toEqual([0, 0, 0.5, 1, 1]);
  expect(ease(0.02)).toBeLessThan(0.001);
});
