import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/world/district/route";
import { polite, UpstreamError } from "@/lib/server/upstream";
import { fromUtm } from "./block/grid";
import { DISTRICT, districtName, forgetDistricts } from "./district";

let HERE = "";
let by = 8072;
const get = (q: string) => GET(new Request(`http://localhost/api/world/district?${q}`));
const fetcher = vi.fn<(url: string) => Promise<Response>>();
let day = Date.parse("2026-12-23T12:00:00Z");

beforeEach(() => {
  // Each test a day later and in another square: the gate and the memory belong to the whole process.
  HERE = `epsg=32614&bx=1552&by=${(by += 100)}`;
  vi.useFakeTimers({ now: (day += 86_400_000) });
  vi.stubEnv("BREAKWATER_DROP_IN", "city");
  fetcher.mockReset();
  fetcher.mockImplementation(async () => Response.json({ address: { neighbourhood: "Downtown", city: "Austin" } }));
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  forgetDistricts();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the name of a district", () => {
  // Answers of Nominatim on 2026-12-23, at 30.267,-97.743, 51.5135,-0.1365, 46.948,7.447 and 35.66,139.70.
  it.each([
    [{ tourism: "Mexic-Arte Museum", house_number: "419", road: "Congress Avenue", neighbourhood: "Downtown", city: "Austin", county: "Travis County", state: "Texas", country: "United States" }, "Downtown, Austin"],
    [{ amenity: "Tapas Brindisa", house_number: "46", road: "Broadwick Street", suburb: "Soho", city: "City of Westminster", state: "England" }, "Soho, City of Westminster"],
    [{ quarter: "Gelbes Quartier", city_district: "Stadtteil I", city: "Bern", state: "Bern/Berne" }, "Gelbes Quartier, Bern"],
    [{ neighbourhood: "宇田川町", city: "渋谷区", postcode: "150-0042", country: "日本" }, "宇田川町, 渋谷区"],
    [{ road: "Pearl Street", city: "Boulder", county: "Boulder County" }, "Boulder"],
    [{ suburb: "Manhattan Community Board 5", city: "New York" }, "New York"],
    [{ village: "Lauterbrunnen", county: "Interlaken-Oberhasli" }, "Lauterbrunnen"],
    [{ county: "Loving County", state: "Texas" }, null],
    [{ city: 7, suburb: "" }, null],
    [undefined, null],
  ])("%j", (address, says) => expect(districtName({ address })).toBe(says));
});

describe("GET /api/world/district", () => {
  it("does not exist without the city page", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    expect((await get(HERE)).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("answers for an 800 m square, asks once for all four squares in it, and lets the CDN keep it a month", async () => {
    const all = await Promise.all([HERE, HERE.replace("1552", "1553")].map(get));
    const r = await get(HERE);
    expect([...all, r].map((a) => a.status)).toEqual([200, 200, 200]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const url = new URL(fetcher.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe("https://nominatim.openstreetmap.org/reverse");
    // The middle of the square, not where a visitor stands.
    expect(["lon", "lat"].map((k) => Number(url.searchParams.get(k)))).toEqual(fromUtm(621_200, (by + 1) * 400, 32614).map((v) => Number(v.toFixed(4))));
    expect(r.headers.get("cache-control")).toBe("public, max-age=86400, s-maxage=2592000, stale-while-revalidate=2592000");
    expect(await r.json()).toMatchObject({ data: { schema: "arxiviq.district/1", epsg: 32614, bx: 1552, by, sizeM: 800, name: "Downtown, Austin" }, provenance: [{ source: { id: "openstreetmap", licenseId: "ODbL-1.0" }, kind: "published" }] });
  });

  it("keeps nothing of the people and houses in the answer", async () => {
    fetcher.mockImplementation(async () => Response.json({ display_name: "Jane Doe, 419, Long Street", address: { house_number: "419", road: "Long Street", city: "Austin" } }));
    expect(await (await get(HERE)).text()).not.toMatch(/Jane|419|Long Street/);
  });

  it("knows that the open sea has no name", async () => {
    fetcher.mockImplementation(async () => Response.json({ error: "Unable to geocode" }));
    const r = await get(HERE);
    expect([r.status, (await r.json()).data.name]).toEqual([200, null]);
  });

  it("refuses free coordinates and other questions", async () => {
    for (const q of ["lat=30.2&lon=-97.7", `${HERE}&stage=first`, `${HERE}&stage=block`, `near=N&${HERE}`, "epsg=32614&bx=1.5&by=8372"]) expect((await get(q)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("stays under its hour, says when to come back, and is never kept as an answer", async () => {
    let good = 0;
    let bad: Response | null = null;
    for (let i = 0; i < 900; i++) {
      const p = get(`epsg=32614&bx=${1000 + (i % 400) * 2}&by=${9000 + 2 * Math.floor(i / 400)}`);
      await vi.advanceTimersByTimeAsync(4_000);
      const r = await p;
      if (r.status === 200) good++;
      else bad = r;
    }
    expect(good).toBeLessThanOrEqual(DISTRICT.hourMost);
    expect(good).toBeGreaterThan(DISTRICT.hourMost * 0.9);
    expect([bad!.status, bad!.headers.get("cache-control")]).toEqual([503, "no-store"]);
    expect(Number(bad!.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("gives way while people search, and gives up rather than stand in their line", async () => {
    // One person's search after another, without a break.
    const people = Array.from({ length: 15 }, () => polite("nominatim", 1100, 60_000, async () => {}));
    const p = get(HERE);
    await vi.advanceTimersByTimeAsync(DISTRICT.waitMs + 600);
    expect((await p).status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all(people);
    expect((await get(HERE)).status).toBe(200);
  });

  it("does not ask a service that has just turned somebody away", async () => {
    await polite("nominatim", 1100, 60_000, async () => { throw new UpstreamError("nominatim", 429, "no"); }).catch(() => {});
    const p = get(HERE);
    await vi.advanceTimersByTimeAsync(DISTRICT.waitMs + 600);
    expect((await p).status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rests after a failure and asks again later", async () => {
    fetcher.mockImplementation(async () => new Response("", { status: 500 }));
    expect((await get(HERE)).status).toBe(503);
    expect((await get("epsg=32614&bx=1600&by=8372")).status).toBe(503);
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockImplementation(async () => Response.json({ address: { city: "Austin" } }));
    await vi.advanceTimersByTimeAsync(120_000);
    expect((await get(HERE)).status).toBe(200);
  });
});
