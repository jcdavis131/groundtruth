import { afterEach, describe, expect, it, vi } from "vitest";
import { parseShare } from "@/lib/globe/share";
import { dropLink, overview } from "./link";
import { safeReturnPath } from "./url";
import { readAddress } from "../../public/drop/main.js";

afterEach(() => { vi.unstubAllEnvs(); });

describe("a link for others", () => {
  it.each([
    [{ lat: 30.26826, lon: -97.74286 }, 16], [{ lat: -33.8676, lon: 151.2078 }, 90], [{ lat: 48.8536, lon: 2.3338 }, 0],
  ])("lands the page at %j, with the map above it to go back to", (spot, hd) => {
    const link = dropLink(spot, hd)!;
    const url = new URL(link, "https://map.example");
    expect(url.pathname).toBe("/drop/index.html");
    // Read by the page itself.
    expect(readAddress(url.search)).toEqual({ ...spot, heading: hd, from: overview(spot, hd) });
    const from = url.searchParams.get("from")!;
    expect(safeReturnPath(from)).toBe(from);
    expect(parseShare(from.slice(1))).toMatchObject({ ...spot, h: 1500, hd, p: -55 });
  });

  it("wraps the heading and opens the game where the build has one", () => {
    const spot = { lat: 1, lon: 2 };
    expect(dropLink(spot, 359.7)).toContain("&hd=0&");
    expect(dropLink(spot, -90)).toContain("&hd=270&");
    expect(dropLink(spot, NaN)).toContain("&hd=0&");
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    expect(dropLink(spot)).toMatch(/^\/breakwater\/index\.html\?lat=1\.00000&lon=2\.00000&/);
  });

  it("is nothing where Drop in opens nothing", () => {
    for (const spot of [{ lat: 91, lon: 0 }, { lat: 85, lon: 0 }, { lat: 0, lon: 180 }, { lat: NaN, lon: 0 }]) expect(dropLink(spot)).toBeNull();
  });
});
