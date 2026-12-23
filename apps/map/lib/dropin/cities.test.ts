import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canDropAt, dropOffer, opensCity } from "./city";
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
