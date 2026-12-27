import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cellBox, quarters, windowOf } from "@/lib/world/cell/grid";
import { encode, png } from "@/lib/world/cell/__tests__/files";
import { forgetCells, GROUNDS, VISITOR } from "@/lib/world/cell/service";
import { forgetRests, LIMITS } from "@/lib/world/cell/sources";
import { GET, OPTIONS } from "./route";

/** Next's shared cache as far as this route uses it: text by key, nothing kept when the producer throws. */
const shared = vi.hoisted(() => new Map<string, string>());
vi.mock("next/cache", () => ({
  unstable_cache: (make: () => Promise<string>, parts: string[]) => async () => {
    const key = parts.join("|");
    if (!shared.has(key)) shared.set(key, await make());
    return shared.get(key)!;
  },
}));
vi.mock("@/lib/server/upstream", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/upstream")>();
  return { ...real, polite: <T,>(_n: string, _i: number, _b: number, run: () => Promise<T>) => run() };
});

const AT = "2026-12-23T07:00:00Z";
const CLOCK = Date.parse("2026-12-23T09:00:00Z");
const CELL = { cx: -9399, cy: 3363 };
const HERE = "cx=-9399&cy=3363";
const GOOD = "public, max-age=3600, s-maxage=604800, stale-while-revalidate=2592000";
const get = (q: string, from = "192.0.2.1") => GET(new Request(`http://localhost/api/world/cell?${q}`, { headers: { "x-forwarded-for": from } }));
/** For a question that will fail: lets the second round and its pauses pass at once. */
const failing = async (q: string) => {
  vi.useFakeTimers({ now: Date.now() });
  const p = get(q);
  await vi.advanceTimersByTimeAsync(10_000);
  return p;
};
const [W, S, E, N] = cellBox(CELL);
const at = (x: number, y: number) => ({ lat: Number((S + y * (N - S)).toFixed(7)), lon: Number((W + x * (E - W)).toFixed(7)) });
const ring = (x: number, y: number, d: number) => [at(x, y), at(x + d, y), at(x + d, y + d), at(x, y + d), at(x, y)];
/** Everything about people and businesses that a map can hold, all of it made up. */
const PRIVATE = {
  name: "Planted Name", "name:en": "Planted Name", shop: "plantedshop", office: "plantedoffice", amenity: "plantedamenity", "addr:street": "Planted Road", "addr:housenumber": "77771", operator: "Planted Ltd",
  owner: "Planted Person", "contact:email": "planted@example.org", phone: "+1 555 0100", website: "https://planted.example.org", description: "Planted words",
};
const house = (id = 1, x = 0.1, y = 0.1) => ({ type: "way", id, nodes: [id * 10, id * 10 + 1, id * 10 + 2, id * 10 + 3, id * 10], tags: { building: "yes", "building:levels": "3", ...PRIVATE }, geometry: ring(x, y, 0.1) });
const road = { type: "way", id: 2, nodes: [901, 902], tags: { highway: "residential", ...PRIVATE }, geometry: [at(-2, 0.5), at(3, 0.5)] };
const lake = { type: "relation", id: 3, tags: { type: "multipolygon", natural: "water", ...PRIVATE }, members: [{ type: "way", ref: 30, role: "outer", geometry: ring(0.6, 0.6, 0.2) }] };
const tree = { type: "node", id: 4, ...at(0.5, 0.2), tags: { natural: "tree", ...PRIVATE } };
const coast = { type: "way", id: 5, nodes: [51, 52], tags: { natural: "coastline", ...PRIVATE }, geometry: [at(0.95, -2), at(0.95, 3)] };
const map = (...elements: unknown[]) => Response.json({ osm3s: { timestamp_osm_base: AT }, elements });
const tooBig = () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [], remark: "runtime error: Query timed out in \"query\"" });
const tile = png(256, () => encode(150));

let mapReply: (query: string) => Promise<Response>;
let tileReply: () => Promise<Response>;
const answerAll = async (url: string, init: RequestInit) => {
  if (url.includes("interpreter")) return mapReply((init.body as URLSearchParams).get("data")!);
  if (url.includes("terrarium")) return tileReply();
  throw new Error(`unexpected host ${url}`);
};
const fetcher = vi.fn(answerAll);
const calls = (part: string) => fetcher.mock.calls.filter(([u]) => u.includes(part)).length;

beforeEach(() => {
  vi.stubEnv("VERCEL", "");
  vi.setSystemTime(CLOCK);
  fetcher.mockClear();
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mapReply = async () => map(house(), road, lake, tree, coast);
  tileReply = async () => new Response(new Uint8Array(tile), { headers: { "x-amz-meta-x-imagery-sources": "srtm/x.tif" } });
  forgetCells();
  forgetRests();
  shared.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/world/cell", () => {
  it("answers with the scene, its sources and a line the CDN keeps", async () => {
    const r = await get(HERE);
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(r.headers.get("cache-control")).toBe(GOOD);
    const { data, provenance, generatedAt } = await r.json();
    expect(data).toMatchObject({
      schema: "arxiviq.scene/3", cell: CELL, bbox: windowOf(CELL), fetchedAt: CLOCK, source: { observedAt: AT, license: expect.stringContaining("openstreetmap.org/copyright") }, complete: true, notes: [],
      roads: [{ id: "osm:way:2", nodeIds: [901, 902] }], buildings: [{ id: "osm:way:1", heightM: 9, heightSource: "levels" }],
      areas: [{ id: "osm:relation:3", kind: "water" }, { id: "osm:coastline", kind: "water" }], trees: [[at(0.5, 0.2).lon, at(0.5, 0.2).lat, null, null, 0]], lines: [], signals: [], lamps: [],
    });
    expect(provenance).toMatchObject([
      { source: { id: "openstreetmap", licenseId: "ODbL-1.0" }, kind: "published", releasedAt: AT, retrievedAt: new Date(CLOCK).toISOString() },
      { source: { id: "openstreetmap" }, kind: "estimate", method: expect.stringContaining("building:levels"), inputs: [{ sourceId: "openstreetmap" }] },
      { source: { id: "openstreetmap" }, kind: "estimate", method: expect.stringContaining("coastline"), inputs: [{ sourceId: "openstreetmap" }] },
    ]);
    expect(generatedAt).toBe(new Date(CLOCK).toISOString());
    expect(calls("terrarium")).toBe(0);
  });

  it("says that heights and lower edges worked out from storeys are estimates, on parts of a building too", async () => {
    const receipts = async (...parts: object[]) => {
      forgetCells();
      shared.clear();
      mapReply = async () => map({ ...house(), tags: { building: "yes" } }, road, ...parts.map((tags, i) => ({ type: "way", id: 50 + i, nodes: [1, 2, 3, 4, 1], tags: { "building:part": "yes", ...tags }, geometry: ring(0.1, 0.1, 0.1) })));
      const { data, provenance } = await (await get(HERE)).json();
      expect(data.buildings[0].parts).toHaveLength(parts.length);
      return provenance.filter((q: { method?: string }) => q.method?.includes("building:min_level")).length;
    };
    expect(await receipts({ height: "20" })).toBe(0);
    expect(await receipts({ height: "20" }, { "building:levels": "3" })).toBe(1);
    expect(await receipts({ height: "20", "building:min_level": "3" })).toBe(1);
    // The reply does not say of an edge whether it is mapped in metres, so it is told how the others came about.
    expect(await receipts({ height: "20", min_height: "9" })).toBe(1);
  });

  it("has no name, shop, office, use, address or contact in any reply", async () => {
    for (const q of [HERE, `${HERE}&part=ground`]) {
      const text = await (await get(q)).text();
      expect(text.length).toBeGreaterThan(1_000);
      expect(text).not.toMatch(/planted|77771|555 0100|"(shop|office|amenity|operator|owner|phone|website|description|tags)"|addr:|contact:|name:/i);
      // "name" and "publisher" belong to the source and to nothing on the map.
      const { data } = JSON.parse(text);
      delete data.source;
      expect(JSON.stringify(data)).not.toContain('"name"');
    }
  });

  it("gives the ground alone, north row first, marked as an estimate", async () => {
    const r = await get(`${HERE}&part=ground`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe(GOOD);
    const { data, provenance } = await r.json();
    expect(data).toMatchObject({ schema: "arxiviq.terrain/1", cell: CELL, status: "ready", verticalDatum: "mixed, near mean sea level", grid: { width: 117, height: 117 } });
    expect(data.grid.elevationsM).toEqual(Array(117 * 117).fill(150));
    expect(data.grid.bbox[0]).toBeLessThan(W);
    expect(data.grid.bbox[3]).toBeGreaterThan(N);
    expect(provenance).toMatchObject([{ source: { id: "aws-terrain-tiles" }, kind: "estimate", method: expect.any(String), inputs: [{ sourceId: "aws-terrain-tiles" }] }]);
    expect(calls("interpreter")).toBe(0);
  });

  it("asks the public services once for any number of visitors", async () => {
    const all = await Promise.all(Array.from({ length: 5 }, (_, i) => get(HERE, `192.0.2.${i}`)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect((await get(HERE)).status).toBe(200);
    expect(calls("interpreter")).toBe(1);
  });

  it("never lets a failing source pass, or be kept, as an empty city", async () => {
    vi.stubEnv("VERCEL", "1");
    mapReply = async () => new Response("<html>", { status: 502 });
    const r = await failing(HERE);
    expect(r.status).toBe(502);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await r.json()).toEqual({ error: expect.any(String), retryAfterS: Number(r.headers.get("retry-after")) });
    expect([...shared.keys()]).toEqual([]);
    // Remembered as a failure for a moment, so a crowd does not knock again and again.
    const before = calls("interpreter");
    expect((await get(HERE, "192.0.2.9")).status).toBe(502);
    expect(calls("interpreter")).toBe(before);
    vi.setSystemTime(CLOCK + 120_000);
    mapReply = async () => map(house());
    expect((await (await get(HERE)).json()).data.buildings).toHaveLength(1);
  });

  it("says when to come back when every service refuses, and when the ground does not load", async () => {
    mapReply = async () => new Response("", { status: 429, headers: { "retry-after": "90" } });
    const r = await failing(HERE);
    expect(r.status).toBe(503);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(60);
    expect(r.headers.get("cache-control")).toBe("no-store");
    tileReply = async () => new Response("", { status: 403 });
    const g = await get(`${HERE}&part=ground`);
    expect([g.status, g.headers.get("cache-control"), g.headers.get("retry-after")]).toEqual([502, "no-store", "5"]);
  });

  it("marks an empty place that only one service vouches for, and does not let it be kept", async () => {
    let n = 0;
    mapReply = async () => (n++ ? new Response("", { status: 500 }) : map());
    const r = await get(HERE);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json()).data).toMatchObject({ roads: [], buildings: [], notes: expect.arrayContaining([expect.stringContaining("no second one could confirm")]) });
    forgetCells();
    forgetRests();
    mapReply = async () => map();
    const sure = await get(HERE);
    expect((await sure.json()).data.roads).toEqual([]);
    expect(sure.headers.get("cache-control")).toBe(GOOD);
  });

  it("does not keep an empty place that only an old copy vouches for", async () => {
    vi.stubEnv("VERCEL", "1");
    let n = 0;
    mapReply = async () => (n++ ? new Response("", { status: 500 }) : Response.json({ osm3s: { timestamp_osm_base: "2026-09-01T00:00:00Z" }, elements: [] }));
    const r = await failing(HERE);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json()).data.notes).toEqual(expect.arrayContaining([expect.stringMatching(/old copy.*2026-09-01/), expect.stringContaining("no second one could confirm")]));
    expect([...shared.keys()]).toEqual([]);
  });

  it("does not ask again for a cell that is too much even in parts until the time it named", async () => {
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [], remark: "runtime error: Query run out of memory" });
    const r = await failing(HERE);
    expect([r.status, r.headers.get("retry-after")]).toEqual([504, "600"]);
    const before = calls("interpreter");
    for (const s of [12, 60, 300]) {
      vi.setSystemTime(Date.now() + s * 1000);
      const again = await get(HERE, "192.0.2.9");
      expect(again.status).toBe(504);
      expect(Number(again.headers.get("retry-after"))).toBeLessThan(600);
    }
    expect(calls("interpreter")).toBe(before);
    vi.setSystemTime(Date.now() + 300_000);
    mapReply = async () => map(house());
    expect((await get(HERE)).status).toBe(200);
  });

  it("takes the parts of a full cell from a healthy service while another has too much to do", async () => {
    const whole = `bbox:${windowOf(CELL)[1].toFixed(7)},${windowOf(CELL)[0].toFixed(7)},${windowOf(CELL)[3].toFixed(7)}`;
    fetcher.mockImplementation(async (url: string, init: RequestInit) => {
      const query = (init.body as URLSearchParams).get("data")!;
      return query.includes(whole) || url.includes("maps.vk.com") ? tooBig() : map(house());
    });
    try {
      vi.useFakeTimers({ now: Date.now() });
      const p = get(HERE);
      await vi.advanceTimersByTimeAsync(40_000);
      expect((await p).status).toBe(200);
    } finally {
      fetcher.mockImplementation(answerAll);
    }
  });

  it("comes back soon to a cell whose parts only met busy services", async () => {
    mapReply = async () => tooBig();
    const r = await failing(HERE);
    expect([r.status, r.headers.get("retry-after")]).toEqual([504, "30"]);
    vi.setSystemTime(Date.now() + 31_000);
    mapReply = async () => map(house());
    const p = get(HERE, "192.0.2.9");
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await p).status).toBe(200);
  });

  it("works out grounds one at a time, a few for one visitor, and lets others have their turn in between", async () => {
    let turns = 0;
    let open = true;
    const count = () => { turns++; if (open) setImmediate(count); };
    const ground = (i: number, from: string) => get(`cx=${-9300 + 3 * i}&cy=3363&part=ground`, from);
    const mine = Array.from({ length: 30 }, (_, i) => ground(i, "192.0.2.1"));
    const others = Array.from({ length: GROUNDS.waiting }, (_, i) => ground(100 + i, `198.51.100.${i}`));
    count();
    const got = (await Promise.all(mine)).map((r) => r.status);
    open = false;
    expect(got.filter((s) => s === 200)).toHaveLength(GROUNDS.each);
    expect(got.filter((s) => s === 429)).toHaveLength(30 - GROUNDS.each);
    expect(turns).toBeGreaterThan(GROUNDS.each);
    const rest = (await Promise.all(others)).map((r) => r.status);
    expect(rest.filter((s) => s === 200)).toHaveLength(GROUNDS.waiting - GROUNDS.each);
    expect(rest.filter((s) => s === 503)).toHaveLength(GROUNDS.each);
    // Places are given back.
    expect((await ground(20, "192.0.2.1")).status).toBe(200);
  }, 30_000);

  it("asks a full cell in quarters and joins them without counting anything twice", async () => {
    const seen: string[] = [];
    mapReply = async (query) => {
      const box = /bbox:([^\]]+)/.exec(query)![1];
      seen.push(box);
      return seen.length === 1 ? tooBig() : map(house(100 + seen.length, 0.1 + seen.length / 10), road, tree);
    };
    const r = await get(HERE);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe(GOOD);
    const { data, provenance } = await r.json();
    expect(data.buildings.map((b: { id: string }) => b.id).sort()).toEqual([102, 103, 104, 105].map((id) => `osm:way:${id}`));
    expect([data.roads.length, data.trees.length, data.complete]).toEqual([1, 1, true]);
    expect(seen.slice(1).sort()).toEqual(quarters(windowOf(CELL)).map(([w, s, e, n]) => [s, w, n, e].map((v) => v.toFixed(7)).join(",")).sort());
    // Two services may have had a share in it; each is named once.
    expect(new Set(provenance.filter((p: { kind: string }) => p.kind === "published").map((p: { upstreamUrl: string }) => p.upstreamUrl)).size).toBe(provenance.filter((p: { kind: string }) => p.kind === "published").length);
  });

  it("keeps the quarters it has when one fails, and asks only for the missing one next time", async () => {
    let n = 0;
    const bad = quarters(windowOf(CELL))[3][1].toFixed(7);
    const east = quarters(windowOf(CELL))[3][0].toFixed(7);
    let broken = true;
    mapReply = async (query) => {
      if (n++ === 0) return tooBig();
      return broken && query.includes(`bbox:${bad},${east}`) ? new Response("", { status: 504 }) : map(house(7));
    };
    const r = await failing(HERE);
    expect(r.status).toBe(504);
    expect(r.headers.get("cache-control")).toBe("no-store");
    broken = false;
    const before = calls("interpreter");
    vi.setSystemTime(Date.now() + 60_000);
    const p = get(HERE);
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await p).status).toBe(200);
    expect(calls("interpreter")).toBe(before + 1);
  });

  it("shares good cells between server processes on the host, and only good ones", async () => {
    vi.stubEnv("VERCEL", "1");
    const both = async () => [await (await get(HERE)).json(), await (await get(`${HERE}&part=ground`)).json()];
    const before = await both();
    expect([...shared.keys()]).toHaveLength(2);
    const asked = fetcher.mock.calls.length;
    forgetCells(); // another process
    vi.setSystemTime(CLOCK + 3_600_000);
    const after = await both();
    expect(fetcher).toHaveBeenCalledTimes(asked);
    after.forEach((r, i) => {
      expect(r.data).toEqual(before[i].data);
      expect(r.provenance).toEqual(before[i].provenance); // the time of the real reading, not of this reply
    });
  });

  it("marks an old copy of the map and keeps it for an hour only", async () => {
    vi.stubEnv("VERCEL", "1");
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: "2026-10-01T00:00:00Z" }, elements: [house()] });
    const r = await get(HERE);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=3600");
    const { data, provenance } = await r.json();
    expect(data).toMatchObject({ source: { observedAt: "2026-10-01T00:00:00Z" }, notes: [expect.stringMatching(/old copy.*2026-10-01/)] });
    expect(provenance[0].releasedAt).toBe("2026-10-01T00:00:00Z");
    expect([...shared.keys()]).toEqual([]);
  });

  it("refuses a copy that is years old and says why", async () => {
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: "2019-01-01T00:00:00Z" }, elements: [house()] });
    const r = await failing(HERE);
    expect(r.status).toBe(502);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json()).error).toMatch(/2019-01-01.*too old/);
  });

  it("stops one visitor who asks for new cells without end, and nobody else", async () => {
    let last = 200;
    let asked = 0;
    for (; asked < 60 && last === 200; asked++) last = (await get(`cx=${-9300 + asked}&cy=3363`)).status;
    expect(last).toBe(429);
    expect(calls("interpreter")).toBeLessThanOrEqual(VISITOR.most);
    expect((await get("cx=-9300&cy=3363")).status).toBe(200); // already built: free
    const refused = await get("cx=-9200&cy=3363");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await get("cx=-9200&cy=3363", "192.0.2.77")).status).toBe(200);
    vi.setSystemTime(CLOCK + 10 * 60_000);
    expect((await get("cx=-9199&cy=3363")).status).toBe(200);
  });

  it("lets one address hold only a small part of the queue, and serves a newcomer at once", async () => {
    let open: (() => void)[] = [];
    mapReply = () => new Promise((ok) => open.push(() => ok(map(house()))));
    const far = (i: number, from: string) => get(`cx=${-9300 + i}&cy=3363`, from);
    const greedy = Array.from({ length: 12 }, (_, i) => far(i, "192.0.2.1"));
    const refused = await Promise.all(greedy.slice(LIMITS.mapEach));
    expect(refused.map((r) => r.status)).toEqual(Array(12 - LIMITS.mapEach).fill(429));
    expect(refused[0].headers.get("cache-control")).toBe("no-store");
    expect(Number(refused[0].headers.get("retry-after"))).toBeLessThanOrEqual(5);
    // Everybody else still finds a place, in a full queue even the greedy one's last.
    const others = Array.from({ length: LIMITS.mapWaiting - LIMITS.mapEach }, (_, i) => far(100 + i, `198.51.100.${i}`));
    const extra = far(200, "198.51.100.200");
    expect((await greedy[LIMITS.mapEach - 1]).status).toBe(503);
    const wait = setInterval(() => { open.forEach((f) => f()); open = []; }, 5);
    expect((await Promise.all([...greedy.slice(0, LIMITS.mapEach - 1), ...others, extra])).every((r) => r.status === 200)).toBe(true);
    clearInterval(wait);
  });

  it("counts a home line's IPv6 addresses as one visitor, and an IPv4 address in either spelling", async () => {
    mapReply = () => new Promise(() => {});
    const far = (i: number, from: string) => get(`cx=${-9300 + i}&cy=3363`, from);
    const settled = (p: Promise<Response>) => Promise.race([p.then((r) => r.status), new Promise((r) => setTimeout(() => r("waits"), 50))]);
    const line = Array.from({ length: LIMITS.mapEach }, (_, i) => settled(far(i, `2001:db8:1:2:${i + 1}::${i}`)));
    expect(await Promise.all(line)).toEqual(Array(LIMITS.mapEach).fill("waits"));
    expect(await settled(far(20, "2001:DB8:1:2::ffff"))).toBe(429);
    expect(await settled(far(21, "2001:0db8:0001:0002:a:b:c:d"))).toBe(429);
    expect(await settled(far(22, "2001:db8:1:3::1"))).toBe("waits");
    forgetRests();
    forgetCells();
    for (let i = 0; i < LIMITS.mapEach; i++) void far(40 + i, "192.0.2.5");
    expect(await settled(far(60, "::ffff:192.0.2.5"))).toBe(429);
  });

  it.each(["", "1"])("gives nobody the refusal of the visitor who asked first (shared cache: %s)", async (host) => {
    vi.stubEnv("VERCEL", host);
    for (let i = 0; i < VISITOR.most; i++) expect((await get(`cx=${-9300 + i}&cy=3363`, "192.0.2.1")).status).toBe(200);
    const [poor, rich] = await Promise.all([get(HERE, "192.0.2.1"), get(HERE, "192.0.2.2")]);
    expect([poor.status, rich.status]).toEqual([429, 200]);
    expect((await get(HERE, "192.0.2.1")).status).toBe(200); // built by now: free
  });

  it("refuses free coordinates and preflights like the other routes", async () => {
    for (const q of ["", "lat=30.2&lon=-97.7", `${HERE}&lat=30.2`, `${HERE}&part=all`, `${HERE}&url=https://example.com`, "cx=1.5&cy=2", "cx=0&cy=8900", "cx=19999&cy=0"]) {
      const r = await get(q);
      expect(r.status).toBe(400);
      expect(await r.json()).toHaveProperty("error");
    }
    expect(OPTIONS().status).toBe(204);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
