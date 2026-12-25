import { describe, expect, it } from "vitest";
import { STOPS, along, countdown, eve, inSeason, landsAt, santaAt } from "./route";

const EVE = Date.UTC(2026, 11, 24);
const MIN = 60_000;
const utc = (day: number, h: number, m = 0) => Date.UTC(2026, 11, day, h, m);

/** Minutes from midnight on a wall clock in `tz`, from -720 to 720. */
function offMidnight(ms: number, tz: string): number {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms).split(":").map(Number);
  const t = h * 60 + m;
  return t > 720 ? t - 1440 : t;
}

describe("Santa's round", () => {
  it("lands everywhere within the hour around midnight there", () => {
    const off = STOPS.map((s) => [s.name, offMidnight(landsAt(s, EVE), s.tz)] as const).filter(([, m]) => Math.abs(m) >= 60);
    expect(off).toEqual([]);
  });

  it("is in Austin at midnight there", () => {
    const s = santaAt(utc(25, 6, 1));
    expect([s.phase, s.last?.name]).toEqual(["stop", "Austin"]);
    expect([s.lon, s.lat]).toEqual([expect.closeTo(-97.74), expect.closeTo(30.27)]);
  });

  it("goes from stop to stop in order, at places on the Earth, with time to fly", () => {
    for (let i = 1; i < STOPS.length; i++) expect(STOPS[i].at - STOPS[i - 1].at, STOPS[i].name).toBeGreaterThanOrEqual(4);
    for (const s of STOPS) expect(Math.abs(s.lon) <= 180 && Math.abs(s.lat) <= 90, s.name).toBe(true);
    expect(new Set(STOPS.map((s) => s.name)).size).toBe(STOPS.length);
  });

  it("never jumps: under 25 km a second all night, also over the date line and the pole", () => {
    let was = santaAt(EVE + 9 * 60 * MIN);
    let fastest = 0;
    for (let t = EVE + 9 * 60 * MIN; t <= EVE + 36 * 60 * MIN; t += 10_000) {
      const now = santaAt(t);
      const rad = Math.PI / 180;
      const cos = Math.sin(was.lat * rad) * Math.sin(now.lat * rad) + Math.cos(was.lat * rad) * Math.cos(now.lat * rad) * Math.cos((now.lon - was.lon) * rad);
      fastest = Math.max(fastest, (Math.acos(Math.min(1, cos)) * 6371) / 10);
      expect(now.presents).toBeGreaterThanOrEqual(was.presents);
      was = now;
    }
    expect(fastest).toBeGreaterThan(1);
    expect(fastest).toBeLessThan(25);
  });

  it("waits at the North Pole, stops, flies, and comes home", () => {
    expect(santaAt(utc(24, 9))).toMatchObject({ phase: "before", visited: 0, last: null, nextAt: utc(24, 9, 30), presents: 0 });
    expect(santaAt(utc(24, 9, 45))).toMatchObject({ phase: "fly", last: null, next: { name: "Kiritimati" } });
    expect(santaAt(utc(25, 0, 8))).toMatchObject({ phase: "stop", last: { name: "London" }, next: { name: "Dublin" }, facesWest: true });
    expect(santaAt(utc(25, 0, 11))).toMatchObject({ phase: "fly", last: { name: "London" }, nextAt: utc(25, 0, 13) });
    expect(santaAt(utc(25, 11, 30))).toMatchObject({ phase: "fly", last: { name: "Pago Pago" }, next: null });
    expect(santaAt(utc(25, 12))).toMatchObject({ phase: "home", visited: STOPS.length, nextAt: null, presents: 2_000_000_000 });
  });

  it("crosses the date line the short way", () => {
    const [lon] = along({ lon: -175, lat: 0 }, { lon: 175, lat: 0 }, 0.5);
    expect(Math.abs(lon)).toBeCloseTo(180);
  });
});

describe("the door to the tracker", () => {
  it("opens for Christmas Eve anywhere on Earth and shuts by itself, every year", () => {
    expect([utc(23, 23, 59), utc(24, 0), utc(25, 0), utc(26, 11, 59), utc(26, 12)].map(inSeason)).toEqual([false, true, true, true, false]);
    expect(inSeason(Date.UTC(2027, 6, 4))).toBe(false);
    expect(eve(utc(26, 12))).toBe(Date.UTC(2027, 11, 24));
    expect(inSeason(Date.UTC(2027, 11, 24, 20))).toBe(true);
  });
});

it("counts down in words a child can read", () => {
  expect([0, 41_000, 221_000, 22_320_000, 200 * 3_600_000].map(countdown)).toEqual(["0:00", "0:41", "3:41", "6 h 12 min", "8 d 8 h"]);
});
