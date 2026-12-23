import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockBox, fromUtm } from "@/lib/world/block/grid";
import chicago from "@/lib/world/block/__tests__/chicago-shore.json";
import { encode, png, tiff } from "@/lib/world/block/__tests__/files";
import { forgetBlocks, NETWORK, VISITOR, visitorOf } from "@/lib/world/block/service";
import { forgetRests, LIMITS } from "@/lib/world/block/sources";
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
const HERE = "epsg=32614&bx=1552&by=8372";
const get = (q: string, from = "192.0.2.1") => GET(new Request(`http://localhost/api/world/block?${q}`, { headers: { "x-forwarded-for": from } }));
/** For a question that will fail: lets the second round and its pauses pass at once. */
const failing = async (q: string) => {
  vi.useFakeTimers({ now: Date.now() });
  const p = get(q);
  await vi.advanceTimersByTimeAsync(10_000);
  return p;
};
const at = (x: number, y: number) => { const [lon, lat] = fromUtm(620_800 + x, 3_348_800 + y, 32614); return { lat, lon }; };
const house = { type: "way", id: 1, nodes: [1], tags: { building: "yes", "addr:street": "Private Road", "contact:email": "a@b.c" }, geometry: [at(10, 10), at(30, 10), at(30, 30), at(10, 10)] };
const road = { type: "way", id: 2, tags: { highway: "residential", name: "Long Street" }, geometry: [at(-900, 200), at(1900, 200)] };
const tile = png(256, () => encode(150));

let mapReply: () => Promise<Response>;
let tileReply: () => Promise<Response>;
let fineReply: (query: URLSearchParams) => Promise<Response>;
const fetcher = vi.fn(async (url: string) => {
  if (url.includes("interpreter")) return mapReply();
  if (url.includes("terrarium")) return tileReply();
  if (url.includes("3DEPElevation")) return fineReply(new URL(url).searchParams);
  throw new Error(`unexpected host ${url}`);
});
/** For a test of the queue alone: without tiles no ground is worked out, which is nearly all of the time such a test takes. */
const noGround = () => { tileReply = async () => new Response("", { status: 404 }); };
const calls = (part: string) => fetcher.mock.calls.filter(([u]) => u.includes(part)).length;

beforeEach(() => {
  vi.stubEnv("BREAKWATER_DROP_IN", "city");
  vi.stubEnv("VERCEL", "");
  vi.setSystemTime(CLOCK);
  fetcher.mockClear();
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house, road] });
  tileReply = async () => new Response(new Uint8Array(tile));
  fineReply = async (query) => {
    const [x, , , y] = query.get("bbox")!.split(",").map(Number);
    return new Response(tiff(401, (i) => 140 + i / 100, { x, y, step: 2 }));
  };
  forgetBlocks();
  forgetRests();
  shared.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/world/block", () => {
  it("does not exist while Drop in is off", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "page");
    const r = await get(HERE);
    expect(r.status).toBe(404);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await get("epsg=1")).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("answers with the map, the first ground, their sources and a line the CDN keeps", async () => {
    const r = await get(HERE);
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=604800, stale-while-revalidate=2592000");
    const text = await r.text();
    expect(text).not.toMatch(/Private Road|a@b\.c|addr:|contact:/);
    const { data, provenance, generatedAt } = JSON.parse(text);
    expect(data).toMatchObject({
      schema: "arxiviq.block/1", epsg: 32614, bx: 1552, by: 8372, origin: [620_800, 3_348_800], sizeM: 400, bbox: blockBox({ epsg: 32614, bx: 1552, by: 8372 }),
      stage: "block", status: "ready", gaps: [], osm: { osm3s: { timestamp_osm_base: AT } },
      ground: { status: "ready", source: "aws-terrain-tiles", n: 81, stepM: 5, baseM: 150 },
    });
    expect(data.osm.elements).toEqual([{ type: "way", id: 1, tags: { building: "yes" }, geometry: house.geometry }, { type: "way", id: 2, tags: road.tags, geometry: road.geometry }]);
    expect(data.ground.cm).toHaveLength(81 * 81);
    expect(provenance).toMatchObject([
      { source: { id: "openstreetmap", licenseId: "ODbL-1.0" }, kind: "published", releasedAt: AT, retrievedAt: new Date(CLOCK).toISOString() },
      { source: { id: "aws-terrain-tiles" }, kind: "estimate", inputs: [{ sourceId: "aws-terrain-tiles" }] },
    ]);
    expect(generatedAt).toBe(new Date(CLOCK).toISOString());
  });

  it("tells each square of a great harbour where the water is, and keeps it like any map", async () => {
    vi.stubEnv("VERCEL", "1");
    const harbour = { type: "relation", id: 7, tags: { natural: "water", name: "Long Harbour" } };
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [
      house, { type: "area", id: 3_600_000_007, tags: harbour.tags }, { type: "area", id: 3_600_000_009 }, harbour,
      { type: "way", id: 8, nodes: [1], geometry: [at(-1_600, 300), at(2_600, 300)] },
    ] });
    for (const [q, inside] of [[HERE, false], ["epsg=32614&bx=1553&by=8373", true]] as const) {
      const r = await get(q);
      const { data, caveats } = await r.json();
      expect(r.headers.get("cache-control")).toContain("s-maxage=604800");
      expect(data.status).toBe("ready");
      expect(data.osm.elements.at(-1)).toMatchObject({ type: "relation", id: 7, inside, members: [{ type: "way", ref: 8, geometry: [at(-1_600, 300), at(2_600, 300)] }] });
      expect(data.osm.elements.at(-1)).not.toHaveProperty("at");
      expect(caveats.join(" ")).toContain("inside");
    }
    expect(calls("interpreter")).toBe(1);
  });

  it("says so for an hour when nobody knows on which side of a great shore the water is", async () => {
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house, { type: "relation", id: 7, tags: { natural: "water" } }, { type: "way", id: 8, geometry: [at(-1_600, 300), at(2_600, 300)] }] });
    const r = await get(HERE);
    expect((await r.json()).data).toMatchObject({ status: "partial", gaps: [{ what: "map", why: "source", note: expect.stringContaining("which side") }] });
    expect(r.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=3600");
  });
  it("does not take a great water with a name but without an area for proof of a dry middle, with few houses around", async () => {
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house, road, { type: "area", id: 3_600_000_009 }, { type: "relation", id: 7, tags: { natural: "water", name: "Long Harbour" } }, { type: "way", id: 8, geometry: [at(-1_600, 300), at(2_600, 300)] }] });
    const r = await get(HERE);
    const { data } = await r.json();
    expect(data).toMatchObject({ status: "partial", gaps: [{ what: "map", why: "source", note: expect.stringContaining("which side") }] });
    expect(data.osm.elements.map((e: { id: number }) => e.id)).toEqual([1, 2]);
    expect(r.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=3600");
  });
  it("asks again after that hour, and tells no other server of the answer", async () => {
    vi.stubEnv("VERCEL", "1");
    const side = [{ type: "area", id: 3_600_000_007, tags: { natural: "water" } }];
    const list = (more: object[]) => async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house, ...more, { type: "relation", id: 7, tags: { natural: "water", name: "Long Harbour" } }, { type: "way", id: 8, geometry: [at(-1_600, 300), at(2_600, 300)] }] });
    mapReply = list([]);
    expect((await (await get(HERE)).json()).data.status).toBe("partial");
    expect([...shared.keys()].filter((k) => k.includes("map/"))).toEqual([]);
    mapReply = list(side);
    vi.setSystemTime(CLOCK + 3_500_000);
    expect((await (await get(HERE)).json()).data.status).toBe("partial");
    expect(calls("interpreter")).toBe(1);
    vi.setSystemTime(CLOCK + 3_700_000);
    expect((await (await get(HERE)).json()).data.status).toBe("ready");
    expect(calls("interpreter")).toBe(2);
  });

  it("asks the public services once for four squares and any number of visitors", async () => {
    const all = await Promise.all([HERE, HERE, "epsg=32614&bx=1553&by=8372", "epsg=32614&bx=1552&by=8373", "epsg=32614&bx=1553&by=8373"].map((q, i) => get(q, `192.0.2.${i}`)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const lists = await Promise.all(all.map(async (r) => (await r.json()).data.osm.elements.map((e: { id: number }) => e.id)));
    expect(lists).toEqual([[1, 2], [1, 2], [2], [], []]);
    expect(calls("interpreter")).toBe(1);
    await get(HERE);
    expect(calls("interpreter")).toBe(1);
    expect(calls("terrarium")).toBeLessThanOrEqual(4);
  });

  it("gives each ground alone, without the map", async () => {
    const first = await (await get(`${HERE}&stage=first`)).json();
    expect(first.data).toMatchObject({ stage: "first", status: "ready", osm: null, ground: { source: "aws-terrain-tiles" } });
    const r = await get(`${HERE}&stage=fine`);
    const fine = await r.json();
    expect(fine.data).toMatchObject({ stage: "fine", osm: null, ground: { status: "ready", source: "usgs-3dep", datum: "NAVD88", n: 201, stepM: 2 } });
    expect(fine.data.ground.baseM + fine.data.ground.cm[200] / 100).toBeCloseTo(142, 2);
    expect(fine.provenance).toMatchObject([{ source: { id: "usgs-3dep" }, kind: "published" }]);
    expect(r.headers.get("cache-control")).toContain("s-maxage=604800");
    expect(calls("interpreter")).toBe(0);
  });

  it("knows without asking that the fine survey ends at the border", async () => {
    const r = await get("epsg=32630&bx=1518&by=13078&stage=fine");
    expect((await r.json()).data).toMatchObject({ status: "ready", ground: { status: "none", cm: null, baseM: null } });
    expect(r.headers.get("cache-control")).toContain("s-maxage=604800");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("never lets a failing source pass, or be kept, as an empty city", async () => {
    mapReply = async () => new Response("<html>", { status: 502 });
    const r = await failing(HERE);
    expect(r.status).toBe(502);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await r.json()).toEqual({ error: expect.any(String), retryAfterS: expect.any(Number) });
    // Remembered as a failure for a moment, so a crowd does not knock again and again.
    const before = calls("interpreter");
    expect((await get(HERE, "192.0.2.9")).status).toBe(502);
    expect(calls("interpreter")).toBe(before);
    vi.setSystemTime(CLOCK + 120_000);
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house] });
    expect((await get(HERE)).status).toBe(200);
  });

  it("marks an empty place that only one service vouches for, and does not let it be kept", async () => {
    let n = 0;
    mapReply = async () => (n++ ? new Response("", { status: 500 }) : Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [] }));
    const r = await get(HERE);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json()).data).toMatchObject({ status: "partial", gaps: [{ what: "map", why: "source" }], osm: { elements: [] } });
    forgetBlocks();
    forgetRests();
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [] });
    const sure = await get(HERE);
    expect((await sure.json()).data).toMatchObject({ status: "ready", osm: { elements: [] } });
    expect(sure.headers.get("cache-control")).toContain("s-maxage");
  });

  it("gives the map without the ground when only the tiles fail, marked and not kept", async () => {
    tileReply = async () => new Response("", { status: 403 });
    const r = await get(HERE);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json()).data).toMatchObject({ status: "partial", gaps: [{ what: "ground", why: "source" }], ground: null, osm: { elements: [{ id: 1 }, { id: 2 }] } });
  });

  it("asks by the square when a group is too much for one question", async () => {
    let n = 0;
    mapReply = async () => (n++ ? Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house] }) : Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [], remark: "runtime error: Query timed out in \"query\"" }));
    expect((await (await get(HERE)).json()).data.osm.elements).toHaveLength(1);
    expect((await get("epsg=32614&bx=1553&by=8372")).status).toBe(200);
    expect(calls("interpreter")).toBe(3);
  });

  it("shares good groups between server processes on the host, and only good ones", async () => {
    vi.stubEnv("VERCEL", "1");
    const before = [await (await get(HERE)).json(), await (await get(`${HERE}&stage=fine`)).json()];
    expect([...shared.keys()]).toHaveLength(3);
    const asked = fetcher.mock.calls.length;
    forgetBlocks(); // another process
    vi.setSystemTime(CLOCK + 3_600_000);
    const after = [await (await get(HERE)).json(), await (await get(`${HERE}&stage=fine`)).json()];
    expect(fetcher).toHaveBeenCalledTimes(asked);
    after.forEach((r, i) => {
      expect(r.data).toEqual(before[i].data);
      expect(r.provenance).toEqual(before[i].provenance); // the time of the real reading, not of this reply
    });
    mapReply = async () => new Response("", { status: 500 });
    expect((await failing("epsg=32614&bx=1700&by=8372")).status).toBe(502);
    expect([...shared.keys()].filter((k) => k.includes("map/"))).toHaveLength(1);
  });

  it("stops one visitor who asks for new squares without end, and nobody else", async () => {
    let last = 200;
    let asked = 0;
    for (; asked < 60 && last === 200; asked++) last = (await get(`epsg=32614&bx=${1000 + asked * 2}&by=8372`)).status;
    expect(last).toBe(429);
    expect(calls("interpreter")).toBeLessThanOrEqual(VISITOR.most);
    const r = await get("epsg=32614&bx=1000&by=8372");
    expect(r.status).toBe(200); // already built: free
    const refused = await get("epsg=32614&bx=1300&by=8372");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await get("epsg=32614&bx=1300&by=8372", "192.0.2.77")).status).toBe(200);
    vi.setSystemTime(CLOCK + 10 * 60_000);
    expect((await get("epsg=32614&bx=1310&by=8372")).status).toBe(200);
  }, 20_000); // it works out the ground of two dozen groups

  it("lets one address hold only a small part of the queue, and serves a newcomer at once", async () => {
    noGround();
    let open: (() => void)[] = [];
    mapReply = () => new Promise((ok) => open.push(() => ok(Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house] }))));
    const far = (i: number, from: string) => get(`epsg=32614&bx=${1000 + i * 2}&by=8372`, from);
    const greedy = Array.from({ length: 12 }, (_, i) => far(i, "192.0.2.1"));
    const refused = await Promise.all(greedy.slice(LIMITS.mapEach));
    expect(refused.map((r) => r.status)).toEqual(Array(12 - LIMITS.mapEach).fill(429));
    expect(refused[0].headers.get("cache-control")).toBe("no-store");
    expect(Number(refused[0].headers.get("retry-after"))).toBeLessThanOrEqual(5);
    // Everybody else still finds a place, in a full queue even the greedy one's last.
    const others = Array.from({ length: LIMITS.mapWaiting - LIMITS.mapEach }, (_, i) => far(100 + i, `198.51.${i}.7`));
    const extra = far(200, "198.51.200.7");
    expect((await greedy[LIMITS.mapEach - 1]).status).toBe(503);
    const wait = setInterval(() => { open.forEach((f) => f()); open = []; }, 5);
    expect((await Promise.all([...greedy.slice(0, LIMITS.mapEach - 1), ...others, extra])).every((r) => r.status === 200)).toBe(true);
    clearInterval(wait);
  });

  it("counts a home line's IPv6 addresses as one visitor, and an IPv4 address in either spelling", async () => {
    noGround();
    mapReply = () => new Promise(() => {});
    const far = (i: number, from: string) => get(`epsg=32614&bx=${1000 + i * 2}&by=8372`, from);
    const settled = (p: Promise<Response>) => Promise.race([p.then((r) => r.status), new Promise((r) => setTimeout(() => r("waits"), 50))]);
    const line = Array.from({ length: LIMITS.mapEach }, (_, i) => settled(far(i, `2001:db8:1:2:${i + 1}::${i}`)));
    expect(await Promise.all(line)).toEqual(Array(LIMITS.mapEach).fill("waits"));
    expect(await settled(far(20, "2001:DB8:1:2::ffff"))).toBe(429);
    expect(await settled(far(21, "2001:0db8:0001:0002:a:b:c:d"))).toBe(429);
    expect(await settled(far(22, "2001:db8:1:3::1"))).toBe("waits");
    forgetRests();
    forgetBlocks();
    for (let i = 0; i < LIMITS.mapEach; i++) void far(40 + i, "192.0.2.5");
    expect(await settled(far(60, "::ffff:192.0.2.5"))).toBe(429);
  });

  it("gives a whole IPv6 network a coarser share, however many of its lines ask", async () => {
    const visitor = (ip: string) => visitorOf(new Request("http://x", { headers: { "x-forwarded-for": ip } }));
    const pays = (ip: string) => { try { visitor(ip).spend(1); return true; } catch { return false; } };
    let good = 0;
    for (let i = 0; i < 1_000; i++) if (pays(`2001:db8:1:${i.toString(16)}::1`)) good++;
    expect(good).toBe(VISITOR.most * NETWORK.times);
    const refused = await get(HERE, "2001:db8:1:ffff::1");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeLessThanOrEqual(5);
    expect((await get(HERE, "2001:db8:2::1")).status).toBe(200); // the next network
    vi.setSystemTime(CLOCK + 60_000);
    expect(pays("2001:db8:1:ffff::1")).toBe(true); // and this one goes on, at its pace
    // What nobody read is given back to both.
    const before = visitor("2001:db8:3:1::1");
    for (let i = 0; i < 1_000; i++) visitor(`2001:db8:3:${i.toString(16)}::1`).spend(1)();
    expect(before.had).toBe(0);
    // The first ground has a purse of its own, and a whole network has a share of that too.
    let grounds = 0;
    for (let i = 0; i < 1_000; i++) try { visitor(`2001:db8:4:${i.toString(16)}::1`).first.spend(1); grounds++; } catch { /* too many */ }
    expect(grounds).toBe(VISITOR.most * NETWORK.times);
    expect(pays("2001:db8:4:1::1")).toBe(true);
    // One IPv4 address is one visitor, whatever its neighbours do.
    for (let i = 0; i < 200; i++) expect(pays(`198.51.100.${i}`)).toBe(true);
  });

  it("sets nobody back for sharing a network with others, as on a phone, unless the network has more than its part", () => {
    const visitor = (ip: string) => visitorOf(new Request("http://x", { headers: { "x-forwarded-for": ip } }));
    // Sixty people land, six of them on phones of one network.
    for (let i = 0; i < 54; i++) for (let k = 0; k < 4; k++) visitor(`192.0.2.${i}`).spend(1);
    for (let i = 0; i < 6; i++) for (let k = 0; k < 4; k++) visitor(`2001:db8:6:${i}::1`).spend(1);
    expect([visitor("192.0.2.99").had, visitor("2001:db8:6:99::1").had]).toEqual([0, 0]);
    expect(visitor("2001:db8:6:1::1").had).toBe(4);
    // One person who goes through the lines of such a network stands behind both, with every new line.
    for (let i = 0; i < 80; i++) visitor(`2001:db8:7:${i.toString(16)}::1`).spend(1);
    expect(visitor("2001:db8:7:fff::1").had).toBeGreaterThanOrEqual(80 / NETWORK.times);
    // The first ground comes from elsewhere and waits in no queue: it takes no part of anybody's turn.
    for (let i = 0; i < 80; i++) visitor(`2001:db8:8:${i.toString(16)}::1`).first.spend(1);
    expect(visitor("2001:db8:8:fff::1").had).toBe(0);
    // Later, when others have had their turn, it is a network like any other again.
    vi.setSystemTime(CLOCK + 1_800_000);
    for (let i = 100; i < 200; i++) for (let k = 0; k < 4; k++) visitor(`192.0.2.${i}`).spend(1);
    expect(visitor("2001:db8:7:fff::1").had).toBe(0);
  });

  it("lets a whole network hold only half of the queue, and puts it behind a newcomer", async () => {
    mapReply = () => new Promise(() => {});
    const far = (i: number, from: string) => get(`epsg=32614&bx=${1000 + i * 2}&by=8372`, from);
    const settled = (p: Promise<Response>) => Promise.race([p.then((r) => r.status), new Promise((r) => setTimeout(() => r("waits"), 50))]);
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => settled(far(i, `2001:db8:1:${i}::1`))));
    expect(all.filter((r) => r === "waits")).toHaveLength(LIMITS.mapNetwork);
    expect(all.filter((r) => r === 429)).toHaveLength(12 - LIMITS.mapNetwork);
    expect(LIMITS.mapNetwork).toBeLessThanOrEqual(LIMITS.mapWaiting / 2);
    const had = (ip: string) => visitorOf(new Request("http://x", { headers: { "x-forwarded-for": ip } })).had;
    expect(had("2001:db8:1:77::1")).toBeGreaterThan(had("2001:db8:2:77::1"));
  });

  it.each(["", "1"])("gives nobody the refusal of the visitor who asked first (shared cache: %s)", async (host) => {
    vi.stubEnv("VERCEL", host);
    for (let i = 0; i < VISITOR.most; i++) expect((await get(`epsg=32614&bx=${1000 + i * 2}&by=8372&stage=fine`, "192.0.2.1")).status).toBe(200);
    const [poor, rich, poorToo] = await Promise.all([get(`${HERE}&stage=fine`, "192.0.2.1"), get(`${HERE}&stage=fine`, "192.0.2.2"), get("epsg=32614&bx=1553&by=8372&stage=fine", "192.0.2.1")]);
    expect([poor.status, rich.status]).toEqual([429, 200]);
    expect([200, 429]).toContain(poorToo.status);
    expect((await get(`${HERE}&stage=fine`, "192.0.2.1")).status).toBe(200); // built by now: free
  });

  it("gives one address a share of the hour, not the whole of it", () => {
    // The purse itself: that new squares are paid from it is what the two tests above show.
    const who = visitorOf(new Request("http://localhost/", { headers: { "x-forwarded-for": "192.0.2.1" } }));
    let good = 0;
    for (let i = 0; i < 360; i++) {
      vi.setSystemTime(CLOCK + i * 10_000);
      try {
        who.spend(1);
        good++;
      } catch { /* too many */ }
    }
    expect(good).toBeGreaterThan(200);
    expect(good).toBeLessThanOrEqual(VISITOR.hourMost + 3600 * VISITOR.hourPerSecond + 1);
  });

  it("keeps what the map needs apart from the first ground, and says the right time to come back", async () => {
    // One new group a second for five minutes: what the visitor may have comes, a refusal is about the map.
    // The ground is paid for all the same when its tiles do not come, and the test is quicker.
    vi.useFakeTimers({ now: CLOCK });
    tileReply = async () => new Response("", { status: 403 });
    const seen: { s: number; status: number; again: number }[] = [];
    for (let s = 0; s < 300; s++) {
      const r = await get(`epsg=32614&bx=${600 + s * 2}&by=8372`);
      seen.push({ s, status: r.status, again: Number(r.headers.get("retry-after")) });
      await vi.advanceTimersByTimeAsync(1_000);
    }
    const good = seen.filter((r) => r.status === 200).length;
    expect(good).toBeGreaterThanOrEqual(VISITOR.most + 300 * VISITOR.perSecond - 2);
    // Whoever comes back when told to is served.
    const refused = seen.filter((r) => r.status === 429);
    for (const { s, again } of refused.slice(0, -5)) expect([s, seen.slice(s + again, s + again + 1).map((r) => r.status)]).toEqual([s, [200]]);
  });

  it("puts whoever comes back behind somebody who has just landed, though the first ground has its own allowance", () => {
    const who = visitorOf(new Request("http://localhost/", { headers: { "x-forwarded-for": "192.0.2.77" } }));
    expect(who.had).toBe(0);
    for (let i = 0; i < 4; i++) who.first.spend(0.25);
    expect(who.had).toBe(1);
    // All of the map's allowance is still there.
    for (let i = 0; i < VISITOR.most; i++) who.spend(1);
    expect(() => who.spend(1)).toThrow(/Too many/);
  });

  it("lets no network of many addresses fill the queue in front of somebody from elsewhere", async () => {
    noGround();
    // An IPv6 network is stopped at its share of the places; IPv4 neighbours fill the line, and one of them makes room.
    const cases: [(i: number) => string, number[]][] = [
      [(i) => `2001:db8:5:${i}::1`, Array(LIMITS.mapWaiting - LIMITS.mapNetwork).fill(429)],
      [(i) => `203.0.113.${i}`, [503]],
    ];
    for (const [from, refused] of cases) {
      forgetBlocks();
      forgetRests();
      let open: (() => void)[] = [];
      mapReply = () => new Promise((ok) => open.push(() => ok(Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house] }))));
      const far = (i: number, who: string) => get(`epsg=32614&bx=${1000 + i * 2}&by=8372`, who);
      const order: string[] = [];
      const many = Array.from({ length: LIMITS.mapWaiting }, (_, i) => far(i, from(i)).then((r) => { if (r.status !== 429) order.push("many"); return r.status; }));
      const newcomer = far(300, "192.0.2.9").then((r) => { order.push("new"); return r.status; });
      const wait = setInterval(() => { open.splice(0, 1).forEach((f) => f()); }, 5);
      expect(await newcomer).toBe(200);
      expect((await Promise.all(many)).filter((s) => s !== 200)).toEqual(refused);
      clearInterval(wait);
      open = [];
      // Behind the first four of the many (one of them was sent away for the newcomer), not behind all.
      expect(order.indexOf("new")).toBeLessThanOrEqual(8);
    }
  });

  it("sends a fine ground question back unasked and free when its time ran out in the line", async () => {
    vi.useFakeTimers({ now: CLOCK });
    // As slow as Austin was: ten people at once, each in a place of their own.
    fineReply = (query) => new Promise((ok) => setTimeout(() => {
      const [x, , , y] = query.get("bbox")!.split(",").map(Number);
      ok(new Response(tiff(401, () => 140, { x, y, step: 2 })));
    }, 12_600));
    const all = Array.from({ length: 10 }, (_, i) => get(`epsg=32614&bx=${1000 + i * 2}&by=8372&stage=fine`, `198.51.${i}.1`));
    await vi.advanceTimersByTimeAsync(60_000);
    const got = await Promise.all(all.map(async (p) => { const r = await p; return { status: r.status, error: ((await r.json()) as { error?: string }).error }; }));
    const served = got.filter((r) => r.status === 200).length;
    expect(served).toBeGreaterThanOrEqual(6);
    expect(calls("3DEPElevation")).toBe(served);
    for (const r of got.filter((g) => g.status !== 200)) expect(r).toEqual({ status: 503, error: expect.stringMatching(/wait for the elevation service/) });
    // The service has done nothing wrong: the next one is asked at once.
    const next = get("epsg=32614&bx=1700&by=8372&stage=fine", "203.0.113.5");
    await vi.advanceTimersByTimeAsync(13_000);
    expect((await next).status).toBe(200);
  });

  it("does not believe a survey picture without one height for long", async () => {
    vi.stubEnv("VERCEL", "1");
    fineReply = async (query) => {
      const [x, , , y] = query.get("bbox")!.split(",").map(Number);
      return new Response(tiff(401, () => -999999, { x, y, step: 2 }, "-999999"));
    };
    const r = await get(`${HERE}&stage=fine`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=3600");
    const { data, caveats } = await r.json();
    expect(data).toMatchObject({ status: "partial", gaps: [{ what: "ground", why: "source" }], ground: { status: "none", cm: null } });
    expect(caveats.join(" ")).toContain("Keep the first ground");
    expect([...shared.keys()]).toEqual([]);
    expect((await (await get(`${HERE}&stage=first`)).json()).data.ground).toMatchObject({ status: "ready", source: "aws-terrain-tiles" });
    // Not asked again at once, but asked again.
    await get(`${HERE}&stage=fine`);
    expect(calls("3DEPElevation")).toBe(1);
    vi.setSystemTime(CLOCK + 3_700_000);
    fineReply = async (query) => {
      const [x, , , y] = query.get("bbox")!.split(",").map(Number);
      return new Response(tiff(401, () => 140, { x, y, step: 2 }));
    };
    expect((await (await get(`${HERE}&stage=fine`)).json()).data).toMatchObject({ status: "ready", ground: { status: "ready" } });
  });

  it("marks an old copy of the map and keeps it for an hour only", async () => {
    vi.stubEnv("VERCEL", "1");
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: "2026-10-01T00:00:00Z" }, elements: [house] });
    const r = await get(HERE);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=3600");
    const { data, provenance } = await r.json();
    expect(data).toMatchObject({ status: "partial", gaps: [{ what: "map", why: "source", note: expect.stringMatching(/old copy.*2026-10-01/) }], osm: { elements: [{ id: 1 }] } });
    expect(provenance[0].releasedAt).toBe("2026-10-01T00:00:00Z");
    expect([...shared.keys()].filter((k) => k.includes("map/"))).toEqual([]);
  });

  it("refuses a copy that is years old and says why", async () => {
    mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: "2019-01-01T00:00:00Z" }, elements: [house] });
    const r = await failing(HERE);
    expect(r.status).toBe(502);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json()).error).toMatch(/2019-01-01.*too old/);
  });

  describe("the skyline", () => {
    const FAR = "epsg=32614&fx=310&fy=1674";
    const box = (x: number, y: number, w: number) => [at(x, y), at(x + w, y), at(x + w, y + w), at(x, y + w), at(x, y)];
    const tower = { type: "way", id: 21, tags: { building: "office", height: "150", name: "The Tower", "addr:street": "Private Road" }, geometry: box(100, 100, 40) };
    const next = { type: "way", id: 22, tags: { building: "yes", "building:levels": "20" }, geometry: box(2_100, 100, 40) };
    const farReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [{ type: "way", id: 2 }, tower, next] });

    it("comes in decimetres with its source, one question for four squares, and stays four weeks", async () => {
      vi.stubEnv("VERCEL", "1");
      mapReply = farReply;
      const r = await get(FAR);
      expect(r.status).toBe(200);
      expect(r.headers.get("access-control-allow-origin")).toBe("*");
      expect(r.headers.get("cache-control")).toBe("public, max-age=86400, s-maxage=2419200, stale-while-revalidate=2592000");
      const text = await r.text();
      expect(text).not.toMatch(/Private Road|The Tower/);
      const { data, provenance } = JSON.parse(text);
      // The house grid of these tests begins at 620800, 3348800: 800 m east and north of this square's corner.
      expect(data).toMatchObject({ schema: "arxiviq.block-far/1", epsg: 32614, fx: 310, fy: 1674, origin: [620_000, 3_348_000], sizeM: 2_000, status: "ready", gaps: [], observedAt: AT, tallM: 28, unitM: 0.1 });
      expect(data.things).toEqual([{ id: "w21", tags: { building: "office", height: "150" }, line: [9_000, 9_000, 400, 0, 0, 400, -400, 0] }]);
      expect(data.water).toEqual({ stepM: 25, n: 81, bits: "", tide: "" });
      expect(provenance).toMatchObject([{ source: { id: "openstreetmap" }, kind: "published", releasedAt: AT }, { kind: "estimate", inputs: [{ sourceId: "openstreetmap" }] }]);
      expect((await (await get("epsg=32614&fx=311&fy=1674")).json()).data.things).toMatchObject([{ id: "w22" }]);
      forgetBlocks(); // another process, three weeks later
      vi.setSystemTime(CLOCK + 21 * 86_400_000);
      expect((await get(FAR)).status).toBe(200);
      expect(calls("interpreter")).toBe(1);
      expect(calls("terrarium")).toBe(0);
    });
    it("says where the water is, and says nothing where the map does not tell the side", async () => {
      const lake = (area: boolean) => async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [{ type: "way", id: 2 }, tower, ...(area ? [{ type: "area", id: 3_600_000_007, tags: { natural: "water" } }] : []),
        { type: "relation", id: 7, tags: { natural: "water", name: "Great Lake" } }, { type: "way", id: 70, geometry: [at(-5_000, 200), at(9_000, 200)] }] });
      mapReply = lake(true); // the middle of the four squares, north of that line, lies in the lake
      const { water } = (await (await get(FAR)).json()).data;
      const bits = Buffer.from(water.bits, "base64");
      const wet = (i: number, j: number) => (bits[(j * 81 + i) >> 3] >> ((j * 81 + i) & 7)) & 1;
      // The line runs 1000 m north of the square's south edge.
      expect([wet(3, 10), wet(3, 38), wet(3, 42), wet(80, 80)]).toEqual([0, 0, 1, 1]);
      mapReply = lake(false);
      const { data, provenance } = await (await get("epsg=32614&fx=340&fy=1674")).json();
      expect(data.water).toBeNull();
      expect(provenance).toHaveLength(1);
    });
    // Chicago's answer of 22 December 2026 with four towers and simpler lines. The middle of the group lies in the lake.
    it("does not swap lake and land where the lake has no area at the map service and too few towers tell the side", async () => {
      const [WEST, EAST] = ["epsg=32616&fx=224&fy=2319", "epsg=32616&fx=225&fy=2319"];
      const share = (water: { bits: string }) => [...Buffer.from(water.bits, "base64")].reduce((n, b) => n + b.toString(2).replaceAll("0", "").length, 0) / 81 ** 2;
      mapReply = async () => Response.json(chicago);
      const whole = await Promise.all([WEST, EAST].map(async (q) => (await (await get(q)).json()).data));
      expect(whole.map((d) => d.status)).toEqual(["ready", "ready"]);
      expect(share(whole[0].water)).toBeCloseTo(0.6, 1);
      expect(share(whole[1].water)).toBeGreaterThan(0.95);
      forgetBlocks();
      mapReply = async () => Response.json({ ...chicago, elements: chicago.elements.filter((e) => e.id !== 3_601_205_149) });
      for (const q of [WEST, EAST]) {
        const r = await get(q);
        expect((await r.json()).data).toMatchObject({ water: null, status: "partial", gaps: [{ what: "map", why: "source", note: expect.stringContaining("which side") }] });
        expect(r.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=3600");
      }
    });
    it("keeps no doubtful skyline longer than an hour, at the edge, in the process or between servers", async () => {
      vi.stubEnv("VERCEL", "1");
      const [plain, OLD] = [[{ type: "way", id: 2 }, tower], "2026-10-01T00:00:00Z"];
      const coast = (id: number, from: number, to: number) => ({ type: "way", id, tags: { natural: "coastline" }, geometry: [at(from, 200), at(to, 200)] });
      const doubts: [string, string, object[], RegExp][] = [
        ["side of a great water", AT, [...plain, { type: "relation", id: 7, tags: { natural: "water", name: "Great Lake" } }, { type: "way", id: 70, geometry: [at(-5_000, 200), at(9_000, 200)] }], /which side/],
        ["broken coast", AT, [...plain, coast(80, 9_000, 1_500), coast(81, 500, -5_000)], /coast.*broken/],
        ["old copy", OLD, plain, /old copy/],
        ["empty place", AT, [], /neither/],
      ];
      for (const [name, base, elements, note] of doubts) {
        forgetBlocks();
        shared.clear();
        fetcher.mockClear();
        vi.setSystemTime(CLOCK);
        mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: base }, elements });
        const r = await get(FAR);
        expect(r.headers.get("cache-control"), name).toBe("public, max-age=300, s-maxage=3600");
        expect((await r.json()).data, name).toMatchObject({ status: "partial", gaps: [{ what: "map", why: "source", note: expect.stringMatching(note) }] });
        expect([...shared.keys()], name).toEqual([]);
        mapReply = farReply;
        vi.setSystemTime(CLOCK + 3_500_000);
        await get(FAR);
        expect(calls("interpreter"), name).toBe(1);
        vi.setSystemTime(CLOCK + 3_700_000);
        expect((await (await get(FAR)).json()).data, name).toMatchObject({ status: "ready", things: [{ id: "w21" }] });
        expect(calls("interpreter"), name).toBe(2);
      }
    });
    it("says so where a water is left out for its open outline, and keeps the rest", async () => {
      mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [{ type: "way", id: 2 }, tower, { type: "way", id: 90, tags: { waterway: "dock" }, geometry: box(300, 300, 600).slice(0, 4) }] });
      const r = await get(FAR);
      expect((await r.json()).data).toMatchObject({ status: "partial", gaps: [{ what: "map", why: "limit", note: expect.stringContaining("not closed") }], water: { bits: "" }, things: [{ id: "w21" }] });
      expect(r.headers.get("cache-control")).toContain("s-maxage=2419200");
    });
    it("does not call the open sea dry because a bridge crosses it", async () => {
      mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [{ type: "way", id: 30, tags: { highway: "motorway", bridge: "yes" }, geometry: [at(-3_000, 100), at(9_000, 100)] }] });
      const { data } = await (await get(FAR)).json();
      expect([data.water, data.things]).toEqual([null, []]);
    });
    it("is empty without doubt where the map knows a street, and in doubt for an hour where it knows nothing", async () => {
      mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [{ type: "way", id: 2 }] });
      expect((await (await get(FAR)).json()).data).toMatchObject({ status: "ready", things: [] });
      mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [] });
      const r = await get("epsg=32614&fx=340&fy=1674");
      expect((await r.json()).data).toMatchObject({ status: "partial", things: [] });
      expect(r.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=3600");
      expect(calls("interpreter")).toBe(2);
    });
    it("asks by the square when four are too much, and fails as a failure", async () => {
      let n = 0;
      mapReply = async () => (n++ ? farReply() : Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [], remark: "runtime error: Query run out of memory" }));
      expect((await (await get(FAR)).json()).data.things).toHaveLength(1);
      expect(calls("interpreter")).toBe(2);
      mapReply = async () => new Response("", { status: 500 });
      const r = await failing("epsg=32614&fx=340&fy=1674");
      expect(r.status).toBe(502);
      expect(r.headers.get("cache-control")).toBe("no-store");
    });
    it("is paid only from the better half of a visitor's purse, and leaves the visitor's place in the queue alone", async () => {
      mapReply = farReply;
      let last = 200;
      let got = 0;
      for (; last === 200 && got < 60; got++) last = (await get(`epsg=32614&fx=${200 + got * 2}&fy=1674`)).status;
      expect(last).toBe(429);
      expect(got - 1).toBe(VISITOR.most / 2);
      mapReply = async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [house] });
      expect((await get(HERE)).status).toBe(200);
      expect(visitorOf(new Request("http://x", { headers: { "x-forwarded-for": "192.0.2.1" } })).had).toBeLessThanOrEqual(2);
    });
    it("does not exist while Drop in is off, and takes only its own spelling", async () => {
      expect((await get("epsg=32614&fx=310&fy=1674&stage=far")).status).toBe(400);
      expect((await get("epsg=32614&fx=310&fy=1674&bx=1")).status).toBe(400);
      vi.stubEnv("BREAKWATER_DROP_IN", "page");
      expect((await get(FAR)).status).toBe(404);
      expect(fetcher).not.toHaveBeenCalled();
    });
  });

  it("lists the next squares without asking anybody", async () => {
    const r = await get(`near=NE&${HERE}&ahead=3`);
    const { data } = await r.json();
    expect(data).toMatchObject({ schema: "arxiviq.block-list/1", near: "NE", ahead: 3, bx: 1552 });
    expect(data.blocks[0]).toEqual({ bx: expect.any(Number), by: expect.any(Number), ring: expect.any(Number), url: `/api/world/block?epsg=32614&bx=${data.blocks[0].bx}&by=${data.blocks[0].by}` });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("has one address for one square: another spelling is sent there and reads nothing", async () => {
    const one = `/api/world/block?${HERE}`;
    for (const [q, to] of [
      ["bx=1552&by=8372&epsg=32614", one], ["epsg=32614&bx=155%32&by=8372", one], [`${HERE}&`, one], [`&${HERE}`, one],
      [`stage=fine&${HERE}`, `${one}&stage=fine`], ["fy=1674&fx=310&epsg=32614", "/api/world/block?epsg=32614&fx=310&fy=1674"],
      [`${HERE}&near=NE`, `/api/world/block?near=NE&${HERE}`], [`near=NE&${HERE}&ahead=2`, `/api/world/block?near=NE&${HERE}`],
    ]) {
      const r = await get(q);
      expect([q, r.status, r.headers.get("location")]).toEqual([q, 308, to]);
      expect(r.headers.get("access-control-allow-origin")).toBe("*");
      expect((await get(to.split("?")[1])).status).toBe(200);
    }
    // Refused before that: what no address of ours has.
    for (const q of [`${HERE}&v=1`, `${HERE}&bx=1552`, `${HERE}&stage=`, `${HERE}&stage=block`, "epsg=32614&bx=01552&by=8372"]) expect((await get(q)).status).toBe(400);
    fetcher.mockClear();
    forgetBlocks();
    expect((await get("bx=1700&by=8372&epsg=32614")).status).toBe(308);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses free coordinates and preflights like the other routes", async () => {
    for (const q of ["lat=30.2&lon=-97.7", `${HERE}&lat=30.2`, `${HERE}&url=https://example.com`, "epsg=32614&bx=1552.5&by=8372"]) expect((await get(q)).status).toBe(400);
    expect(OPTIONS().status).toBe(204);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
