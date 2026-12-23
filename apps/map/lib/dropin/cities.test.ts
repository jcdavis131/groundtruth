import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canDropAt, dropOffer, inLower48, opensCity } from "./city";
import { PLACES } from "./places";
import { CITY_PATH, cityOn, dropInAnywhere, dropInMode, dropInOn, dropInPath, US_PAGE } from "./setting";

const GAME = "https://game.example.com";
const AUSTIN = { lat: 30.2672, lon: -97.7431 };
const ABROAD = [{ lat: 51.5136, lon: -0.089 }, { lat: 43.6532, lon: -79.3832 }, { lat: 21.2766, lon: -157.8278 }, { lat: 61.2176, lon: -149.8997 }, { lat: 0, lon: 0 }];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("DROP_IN", () => {
  it("adds the city page for 1 and true, and changes nothing for everything else", () => {
    for (const raw of ["1", " 1\n", "true", "TRUE"]) expect(dropInMode(undefined, raw)).toBe("city");
    for (const raw of [undefined, "", " ", "0", "false", "no", "off", "2", GAME]) expect(dropInMode(undefined, raw)).toBe("page");
  });

  it("leaves a build with the separate game as it is", () => {
    for (const raw of [undefined, "", "1"]) expect(dropInMode(GAME, raw)).toBe("1");
    expect(dropInMode("http://not.https.example", "1")).toBe("city");
  });

  async function config(dropIn: string | undefined, origin?: string) {
    vi.stubEnv("DROP_IN", dropIn);
    vi.stubEnv("BREAKWATER_ORIGIN", origin);
    vi.resetModules();
    return (await import("../../next.config")).default;
  }
  it("is fixed when the app is built, for the browser and the server alike", async () => {
    // Without it the build is told exactly what it was told before there was a city page.
    for (const raw of [undefined, "", "0", "yes please"]) expect((await config(raw)).env).toStrictEqual({ BREAKWATER_DROP_IN: "page" });
    expect((await config("1")).env).toStrictEqual({ BREAKWATER_DROP_IN: "city" });
    const game = await config("1", GAME);
    expect(game.env).toStrictEqual({ BREAKWATER_DROP_IN: "1" });
    expect(((await game.rewrites?.()) as { afterFiles: unknown[] }).afterFiles).toHaveLength(2);
  });

  it("is read from the build alone, never from what the server happens to have set", () => {
    vi.stubEnv("DROP_IN", "1");
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    expect(cityOn()).toBe(false);
  });

  it("is one of three builds: the page for the US, the game, or the page and the city", () => {
    for (const [built, on, city, anywhere] of [["", false, false, false], ["page", true, false, false], ["1", true, false, true], ["city", true, true, false]] as const) {
      vi.stubEnv("BREAKWATER_DROP_IN", built);
      expect([built, dropInOn(), cityOn(), dropInAnywhere()]).toEqual([built, on, city, anywhere]);
    }
    expect(CITY_PATH).toBe("/city");
    expect(dropInPath()).toBe("/drop/index.html");
  });
});

describe("which page opens where", () => {
  describe("with the city page", () => {
    beforeEach(() => { vi.stubEnv("BREAKWATER_DROP_IN", "city"); });

    it("is the city outside the contiguous US, whatever is chosen for the US", () => {
      for (const spot of ABROAD) for (const us of ["drop", "city"] as const) expect([spot, opensCity(spot, us)]).toEqual([spot, true]);
    });
    it("is inside the US what the one constant says, for either value", () => {
      expect(opensCity(AUSTIN, "drop")).toBe(false);
      expect(opensCity(AUSTIN, "city")).toBe(true);
      expect(opensCity(AUSTIN)).toBe(US_PAGE === "city");
    });
    it("stays the live page inside the US until the owner decides otherwise", () => expect(US_PAGE).toBe("drop"));
    it.each(["drop", "city"] as const)("keeps the welcome's word when a US spot opens the %s page: start in Austin, or anywhere", (us) => {
      const picker = readFileSync(path.resolve(__dirname, "../../components/hud/PersonaPicker.tsx"), "utf8");
      expect(/Start in ([A-Z][\w ]*), or anywhere\./.exec(picker)?.[1]).toBe(PLACES[0].city); // the first of the places it then offers
      // Each spot has a page that can show it: the one for the US has streets for the contiguous states only.
      const world = [...PLACES, ...ABROAD];
      for (let lat = -84; lat <= 84; lat += 4) for (let lon = -180; lon < 180; lon += 5) world.push({ lat, lon });
      for (const spot of world) expect([spot, opensCity(spot, us) || inLower48([spot.lon, spot.lat])]).toEqual([spot, true]);
      expect(opensCity(PLACES[0], us)).toBe(us === "city");
    });
    it("offers a way in everywhere, and the US page's own button only over the US, as before", () => {
      for (const spot of [AUSTIN, ...ABROAD]) expect(canDropAt(spot)).toBe(true);
      const over = ({ lat, lon }: typeof AUSTIN) => dropOffer({ centre: [lon, lat], under: [lon, lat], height: 4000 }).state;
      expect([over(AUSTIN), over(ABROAD[0])]).toEqual(["ready", "outside"]);
    });
  });

  it("is never the city in any other build", () => {
    for (const built of ["", "page", "1"]) {
      vi.stubEnv("BREAKWATER_DROP_IN", built);
      for (const spot of [AUSTIN, ...ABROAD]) for (const us of ["drop", "city"] as const) expect(opensCity(spot, us)).toBe(false);
    }
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    expect([canDropAt(AUSTIN), ...ABROAD.map(canDropAt)]).toEqual([true, false, false, false, false, false]);
  });
});
