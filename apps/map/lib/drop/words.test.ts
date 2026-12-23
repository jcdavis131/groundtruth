import { describe, expect, it } from "vitest";
import { atSunClock, compassWord, districtOf, metres, placeLine, sunClock, troubleLine, weatherLine } from "./words";

describe("trouble", () => {
  const t = [{ svc: "blocks", why: "answered 503", when: 1000 }];
  it("is told only when it can be seen", () => {
    expect(troubleLine(t, 1, 2000)).toBeNull();
    expect(troubleLine(t, 0.3, 2000)).toMatch(/map service is busy/);
    expect(troubleLine(t, 0.3, 60_000)).toBeNull();
    // The pauses between two questions grow, and the word stays until the next one.
    expect(troubleLine([{ ...t[0], again_s: 60 }], 0.3, 55_000)).toMatch(/map service is busy/);
    expect(troubleLine([{ svc: "nws", why: "", when: 1000 }], 0.3, 2000)).toBeNull();
    expect(troubleLine([], 1, 0, false)).toMatch(/offline/);
  });
});

describe("the sign's second line", () => {
  // Answers of the geocoder on 2026-12-23.
  it.each([
    ["Scarbrough Building, Congress Avenue, Downtown, Austin, Travis County, Texas, 78701, United States", "Congress Avenue", "Downtown, Austin"],
    ["DuSable Founder's Way, Near North Side, Chicago, North Chicago Township, Cook County, Illinois, 60611, United States", null, "Near North Side, Chicago"],
    ["Tower Bridge, Tower Bridge Piazza, Butler's Wharf, Bermondsey Village, Bermondsey, London Borough of Southwark, Greater London, England, SE1 2UP, United Kingdom", "Tower Bridge Piazza", "Butler's Wharf, Bermondsey"],
    ["Pearl Street, Boulder, Boulder County, Colorado, 80302, United States", "Pearl Street", "Boulder"],
    ["France", null, null],
    [undefined, null, null],
  ])("%s", (line, street, says) => expect(districtOf(line, street)).toBe(says));
});

describe("time by the sun", () => {
  it("goes there and back", () => {
    const now = Date.parse("2026-12-23T08:00:00Z");
    expect(sunClock(now, 0)).toBe("08:00");
    expect(sunClock(now, -90)).toBe("02:00");
    for (const lon of [-179, -97.7, 0, 139.7]) {
      const t = atSunClock(now, lon, 615);
      expect(sunClock(t, lon)).toBe("10:15");
      expect(Math.abs(t - now)).toBeLessThan(86_400_000);
    }
  });
});

describe("small words", () => {
  it("says distances and directions", () => {
    expect([metres(3), metres(42), metres(433), metres(1540)]).toEqual(["5 m", "40 m", "430 m", "1.5 km"]);
    expect([compassWord(0), compassWord(350), compassWord(-90), compassWord(135)]).toEqual(["north", "north", "west", "south-east"]);
  });
  it("says the weather", () => {
    expect(weatherLine(null)).toMatch(/calm/);
    expect(weatherLine({ temp_c: 16.7, cloud: 0 })).toBe("17 °C, clear");
    expect(weatherLine({ temp_c: null, rain_mm_h: 2 })).toBe("rain");
  });
  it("says what a place lacks", () => {
    expect(placeLine({ us: true, empty: false, noStreet: false })).toBeNull();
    expect(placeLine({ us: false, empty: false, noStreet: false })).toMatch(/coarse/);
    expect(placeLine({ us: true, empty: true, noStreet: true })).toMatch(/nothing is mapped/);
    // Out at sea the heights are a dry plain: nobody is told that this is real.
    expect(placeLine({ us: true, empty: true, noStreet: true })).toMatch(/at sea/);
    expect(placeLine({ us: true, empty: true, noStreet: true })).not.toMatch(/are real/);
    // No answer is not the same as an empty place.
    expect(placeLine({ us: true, empty: false, noStreet: true, silent: true })).toMatch(/No map service has answered/);
    // The map came, the heights did not: the service that is missing is the one that is named.
    expect(placeLine({ us: true, empty: false, noStreet: true, silent: true, heights: "none" })).toMatch(/^The height service/);
    expect(placeLine({ us: false, empty: false, noStreet: false, heights: "level" })).toMatch(/No height service.*level ground/);
  });
});
