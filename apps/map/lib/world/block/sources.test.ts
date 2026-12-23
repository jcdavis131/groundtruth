import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boxAround } from "./grid";
import { askFar, askFineGround, askMap, BlockError, forgetHours, forgetRests, LIMITS, mapOrder } from "./sources";
import { tiff } from "./__tests__/files";

vi.mock("@/lib/server/upstream", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/upstream")>();
  return { ...real, polite: <T,>(_n: string, _i: number, _b: number, run: () => Promise<T>) => run() };
});

const AUSTIN = boxAround(32614, 620_800, 3_348_800, 800);
const NANTES = boxAround(32630, 606_400, 5_230_400, 800);
const AT = "2026-12-23T07:00:00Z";
const tree = (id: number) => ({ type: "node", id, lat: 30.26, lon: -97.74, tags: { natural: "tree" } });
const answer = (...elements: unknown[]) => Response.json({ osm3s: { timestamp_osm_base: AT }, elements });
const visitor = (name: string, had = 0) => ({ name, had });
const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const asked = () => fetcher.mock.calls.map(([u]) => new URL(u).host);
/** Never answers, but gives up when told to. */
const silent = (init: RequestInit) => new Promise<Response>((_ok, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)));

beforeEach(() => {
  // A fixed day: the age of a map copy counts.
  vi.useFakeTimers({ now: Date.parse(AT) + 3_600_000 });
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  forgetRests();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("askMap", () => {
  it("prefers the quick service where this site may use it, and never asks it elsewhere", () => {
    expect(mapOrder(AUSTIN)).toEqual(["dresel", "vk", "de"]);
    expect(mapOrder(NANTES)).toEqual(["vk", "de"]);
  });

  it("asks one service when it answers in time", async () => {
    fetcher.mockImplementation(async () => answer(tree(1)));
    const a = await askMap(AUSTIN);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked()).toEqual(["ovp.dresel.systems"]);
    expect(a).toMatchObject({ service: "Dresel Systems", sure: true, observedAt: AT, elements: [{ id: 1 }] });
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
  });

  it("asks the second after 3 s of silence, takes the first answer and drops the other request", async () => {
    let dropped = false;
    fetcher.mockImplementation((url, init) => {
      if (url.includes("dresel")) {
        init.signal!.addEventListener("abort", () => { dropped = true; });
        return silent(init);
      }
      return Promise.resolve(answer(tree(2)));
    });
    const p = askMap(AUSTIN);
    await vi.advanceTimersByTimeAsync(LIMITS.raceAfterMs - 600);
    expect(asked()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_200);
    expect((await p).service).toBe("VK Maps");
    expect(dropped).toBe(true);
    expect(asked()).toEqual(["ovp.dresel.systems", "maps.vk.com"]);
  });

  it("goes on at once after a failure and lets the service that failed rest", async () => {
    fetcher.mockImplementation(async (url) => (url.includes("dresel") ? new Response("x", { status: 504 }) : answer(tree(3))));
    await askMap(AUSTIN);
    await askMap(AUSTIN);
    expect(asked()).toEqual(["ovp.dresel.systems", "maps.vk.com", "maps.vk.com"]);
    await vi.advanceTimersByTimeAsync(LIMITS.restMs + 1);
    await askMap(AUSTIN);
    expect(asked().at(-2)).toBe("ovp.dresel.systems");
  });

  it("stays away as long as the service asks", async () => {
    fetcher.mockImplementation(async (url) => (url.includes("dresel") ? new Response("x", { status: 429, headers: { "retry-after": "120" } }) : answer(tree(3))));
    await askMap(AUSTIN);
    await vi.advanceTimersByTimeAsync(110_000);
    await askMap(AUSTIN);
    expect(asked().filter((h) => h.includes("dresel"))).toHaveLength(1);
  });

  it("leaves a service alone for a minute after a 429 that names no time", async () => {
    fetcher.mockImplementation(async (url) => (url.includes("dresel") ? new Response("x", { status: 429 }) : answer(tree(3))));
    await askMap(AUSTIN);
    await vi.advanceTimersByTimeAsync(58_000);
    await askMap(AUSTIN);
    expect(asked().filter((h) => h.includes("dresel"))).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    await askMap(AUSTIN);
    expect(asked().filter((h) => h.includes("dresel"))).toHaveLength(2);
  });

  it("rests longer after each further 504, but no longer than it takes a visitor to look away", async () => {
    fetcher.mockImplementation(async (url) => (url.includes("dresel") ? new Response("x", { status: 504 }) : answer(tree(3))));
    const times: number[] = [];
    for (let s = 0; s < 1_500; s += 2) {
      const before = asked().filter((h) => h.includes("dresel")).length;
      await askMap(AUSTIN);
      if (asked().filter((h) => h.includes("dresel")).length > before) times.push(s);
      // Only the back-off is looked at here, not the hour's ceiling.
      forgetHours();
      await vi.advanceTimersByTimeAsync(2_000);
    }
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(gaps.slice(0, 4)).toEqual([4, 12, 36, 36]);
    // Nobody waits minutes for a service that has long been back, and none is asked more than 100 times an hour while it is away.
    expect(Math.max(...gaps)).toBeLessThanOrEqual(38);
    expect(gaps.at(-1)).toBeGreaterThanOrEqual(36);
  });

  it("stays away for minutes from a service that goes on refusing", async () => {
    fetcher.mockImplementation(async (url) => (url.includes("dresel") ? new Response("x", { status: 429 }) : answer(tree(3))));
    const times: number[] = [];
    for (let s = 0; s < 1_500; s += 2) {
      const before = asked().filter((h) => h.includes("dresel")).length;
      await askMap(AUSTIN);
      if (asked().filter((h) => h.includes("dresel")).length > before) times.push(s);
      forgetHours();
      await vi.advanceTimersByTimeAsync(2_000);
    }
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(gaps.slice(0, 4)).toEqual([60, 60, 60, 108]);
    expect(gaps.at(-1)).toBeGreaterThanOrEqual(300);
  });

  it("asks no service more often in an hour than its ceiling, whatever comes in", async () => {
    const times: Record<string, number[]> = { "maps.vk.com": [], "overpass-api.de": [] };
    fetcher.mockImplementation(async (url) => { times[new URL(url).host].push(Date.now()); return answer(tree(3)); });
    const all: Promise<unknown>[] = [];
    for (let i = 0; i < 2_000; i++) {
      all.push(askMap(NANTES, visitor(`${i}`)).catch((e: unknown) => e));
      await vi.advanceTimersByTimeAsync(4_000);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    const refused = (await Promise.all(all)).filter((r) => r instanceof BlockError);
    // Never closed for long: the hour's share comes back bit by bit.
    for (const r of refused) expect([r.status, r.retryAfterS <= 40]).toEqual([503, true]);
    const inAnyHour = (l: number[]) => Math.max(...l.map((t, i) => l.filter((u, k) => k >= i && u < t + 3_600_000).length));
    expect(inAnyHour(times["maps.vk.com"])).toBeLessThanOrEqual(LIMITS.mapHour.vk);
    expect(inAnyHour(times["maps.vk.com"])).toBeGreaterThan(LIMITS.mapHour.vk * 0.9);
    expect(inAnyHour(times["overpass-api.de"])).toBeLessThanOrEqual(LIMITS.mapHour.de);
    expect(refused.length).toBeGreaterThan(500);
  }, 20_000);

  it("lets a question wait for the next bit of the hour's share instead of turning it away", async () => {
    fetcher.mockImplementation(async () => answer(tree(3)));
    const go = (i: number) => askMap(NANTES, visitor(`${i}`));
    for (let i = 0; i < (LIMITS.mapHour.vk + LIMITS.mapHour.de) / 6; i++) await go(i);
    const p = go(1_000);
    const spent = fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetcher).toHaveBeenCalledTimes(spent);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toMatchObject({ sure: true });
  });

  it("does not race when little is left of a service's share", async () => {
    fetcher.mockImplementation(async () => answer(tree(3)));
    for (let i = 0; i < LIMITS.mapHour.de / 8; i++) {
      fetcher.mockImplementation(async (url) => (url.includes("vk") ? new Response("", { status: 502 }) : answer(tree(3))));
      forgetRests(false);
      await askMap(NANTES);
    }
    forgetRests(false);
    fetcher.mockReset();
    fetcher.mockImplementation(async (url, init) => (url.includes("vk") ? silent(init) : answer(tree(3))));
    const p = askMap(NANTES).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(LIMITS.raceAfterMs + 5_000);
    expect(asked()).toEqual(["maps.vk.com"]);
    await vi.advanceTimersByTimeAsync(LIMITS.mapTotalMs);
    expect(await p).toMatchObject({ status: 504 });
  });

  it("takes turns between visitors, so one with many questions does not hold up the rest", async () => {
    const order: string[] = [];
    fetcher.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 1_000)); return answer(tree(5)); });
    const go = (who: string) => askMap(NANTES, visitor(who)).then(() => order.push(who));
    const all = [...Array.from({ length: LIMITS.mapEach }, () => go("many")), go("one"), go("two")];
    await expect(askMap(NANTES, visitor("many"))).rejects.toMatchObject({ status: 429, retryAfterS: 3 });
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all(all);
    expect(order.indexOf("one")).toBeLessThanOrEqual(2);
    expect(order.indexOf("two")).toBeLessThan(order.lastIndexOf("many"));
  });

  it("makes room in a full queue for a landing, never for more of the same", async () => {
    fetcher.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 1_000)); return answer(tree(5)); });
    const there = Array.from({ length: LIMITS.mapWaiting }, (_, i) => askMap(NANTES, visitor(`there ${i}`, 4)).then(() => "came", (e: BlockError) => e.status));
    await expect(askMap(NANTES, visitor("also there", 4))).rejects.toMatchObject({ status: 503 });
    const landing = askMap(NANTES, visitor("new"));
    await vi.advanceTimersByTimeAsync(2_100);
    expect(await landing).toMatchObject({ sure: true });
    await vi.advanceTimersByTimeAsync(20_000);
    const ends = await Promise.all(there);
    expect(ends.filter((e) => e === 503)).toHaveLength(1);
    expect(ends.filter((e) => e === "came")).toHaveLength(LIMITS.mapWaiting - 1);
  });

  it("returns the price of a question that no service was asked", async () => {
    let paid = 0;
    const pay = () => { paid++; return () => { paid--; }; };
    fetcher.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 1_000)); return answer(tree(5)); });
    const there = Array.from({ length: LIMITS.mapWaiting }, (_, i) => askMap(NANTES, visitor(`${i}`, 4), pay).catch(() => {}));
    void askMap(NANTES, visitor("new"));
    expect(paid).toBe(LIMITS.mapWaiting - 1);
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all(there);
    expect(paid).toBe(LIMITS.mapWaiting - 1);
    fetcher.mockImplementation(async () => new Response("", { status: 429 }));
    const refused = askMap(NANTES, visitor("a"), pay).catch(() => {});
    await vi.advanceTimersByTimeAsync(10_000);
    await refused;
    expect(paid).toBe(LIMITS.mapWaiting);
    await askMap(NANTES, visitor("b"), pay).catch(() => {}); // all are resting
    expect(paid).toBe(LIMITS.mapWaiting);
  });

  it("looks for a newer copy when the first is old, and takes the old one only when there is none", async () => {
    const old = (...elements: unknown[]) => Response.json({ osm3s: { timestamp_osm_base: "2026-09-01T00:00:00Z" }, elements });
    vi.setSystemTime(Date.parse(AT) + 3_600_000);
    fetcher.mockImplementation(async (url) => (url.includes("dresel") ? old(tree(1)) : answer(tree(2))));
    expect(await askMap(AUSTIN)).toMatchObject({ service: "VK Maps", sure: true, old: false });
    fetcher.mockImplementation(async (url, init) => (url.includes("dresel") ? old(tree(1)) : silent(init)));
    const p = askMap(AUSTIN);
    await vi.advanceTimersByTimeAsync(LIMITS.oldWaitMs + 100);
    expect(await p).toMatchObject({ service: "Dresel Systems", sure: false, old: true, elements: [{ id: 1 }] });
  });

  it("does not take a copy from the future or from years ago", async () => {
    for (const at of ["2019-01-01T00:00:00Z", "2031-01-01T00:00:00Z"]) {
      forgetRests();
      vi.setSystemTime(Date.parse(AT));
      fetcher.mockReset();
      fetcher.mockImplementation(async () => Response.json({ osm3s: { timestamp_osm_base: at }, elements: [tree(1)] }));
      const p = askMap(NANTES).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await p).toMatchObject({ status: 502, message: expect.stringContaining(at.slice(0, 10)) });
    }
  });

  it("believes in an empty place only when two services say so", async () => {
    fetcher.mockImplementation(async (url) => (url.includes("dresel") ? answer() : answer(tree(4))));
    expect((await askMap(AUSTIN)).elements).toHaveLength(1);
    fetcher.mockImplementation(async () => answer());
    expect(await askMap(AUSTIN)).toMatchObject({ elements: [], sure: true });
    fetcher.mockImplementation(async (url) => (url.includes("dresel") ? answer() : new Response("x", { status: 500 })));
    expect(await askMap(AUSTIN)).toMatchObject({ elements: [], sure: false });
  });

  it("reports failure when nobody answers, and never an empty place", async () => {
    fetcher.mockImplementation(async () => new Response("<html>", { status: 502 }));
    const p = askMap(AUSTIN).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p).toMatchObject({ status: 502, tooBig: false });
    // Twice each, and all three rest now, so the next question is turned away without a call.
    const before = fetcher.mock.calls.length;
    expect(before).toBe(6);
    await expect(askMap(AUSTIN)).rejects.toBeInstanceOf(BlockError);
    expect(fetcher).toHaveBeenCalledTimes(before);
  });

  it("goes round once more when every gateway fails for a second", async () => {
    let n = 0;
    fetcher.mockImplementation(async () => (n++ < 2 ? new Response("<html>", { status: 504 }) : answer(tree(7))));
    const p = askMap(NANTES);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await p).elements).toHaveLength(1);
    expect(asked()).toEqual(["maps.vk.com", "overpass-api.de", "maps.vk.com"]);
  });

  it("says when a square is too much for one question", async () => {
    fetcher.mockImplementation(async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [], remark: "runtime error: Query timed out in \"query\"" }));
    await expect(askMap(AUSTIN)).rejects.toMatchObject({ status: 504, tooBig: true });
    expect(asked()).toEqual(["ovp.dresel.systems"]);
  });

  it("asks each service one thing at a time and turns away a long queue", async () => {
    const open = new Map<string, number>();
    let most = 0;
    fetcher.mockImplementation(async (url) => {
      open.set(url, (open.get(url) ?? 0) + 1);
      most = Math.max(most, open.get(url)!);
      await new Promise((r) => setTimeout(r, 1_000));
      open.set(url, open.get(url)! - 1);
      return answer(tree(5));
    });
    const all = Array.from({ length: LIMITS.mapWaiting }, (_, i) => askMap(AUSTIN, visitor(`${i}`)));
    await expect(askMap(AUSTIN)).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.all(all);
    expect(most).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(LIMITS.mapWaiting);
  });

  it("ends within its time even when everybody is silent", async () => {
    fetcher.mockImplementation((_u, init) => silent(init));
    const p = askMap(NANTES).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(LIMITS.mapTotalMs + 1);
    expect(await p).toMatchObject({ status: 504 });
  });
});

describe("askFar", () => {
  const FAR = boxAround(32630, 604_000, 5_228_000, 4_000);
  const tower = { type: "way", id: 1, tags: { building: "yes", height: "60" }, geometry: [[0, 0], [1, 0], [1, 1], [0, 0]].map(([x, y]) => ({ lat: 47.2 + y / 1e3, lon: -1.55 + x / 1e3 })) };
  const street = { type: "way", id: 2 };
  /** Which question a call carried. */
  const what = (i: number) => (String(fetcher.mock.calls[i][1].body).includes("tree") ? "map" : "far");
  const slow = (ms: number) => async (_u: string, init: RequestInit) => {
    await new Promise<void>((ok, no) => { const t = setTimeout(ok, ms); init.signal!.addEventListener("abort", () => { clearTimeout(t); no(init.signal!.reason); }); });
    return String(init.body).includes("tree") ? answer(tree(5)) : answer(street, tower);
  };

  it("asks one service once, however slow it is, and believes in a place without towers", async () => {
    fetcher.mockImplementation(slow(12_000));
    const p = askFar(FAR, visitor("a"));
    await vi.advanceTimersByTimeAsync(12_100);
    expect(await p).toMatchObject({ sure: true, elements: [{ id: 1 }] });
    fetcher.mockImplementation(async () => answer(street));
    expect(await askFar(FAR, visitor("a"))).toMatchObject({ sure: true, elements: [] });
    fetcher.mockImplementation(async () => answer());
    expect(await askFar(FAR, visitor("a"))).toMatchObject({ sure: false, elements: [] });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("waits until no landing waits", async () => {
    fetcher.mockImplementation(slow(5_000));
    const maps = [0, 1, 2].map((i) => askMap(NANTES, visitor(`m${i}`)));
    const far = askFar(FAR, visitor("f"));
    await vi.advanceTimersByTimeAsync(100);
    expect([what(0), what(1)]).toEqual(["map", "map"]);
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all(maps);
    expect(await far).toMatchObject({ elements: [{ id: 1 }] });
    const kinds = fetcher.mock.calls.map((_, i) => what(i));
    expect(kinds.indexOf("far")).toBeGreaterThanOrEqual(3);
    expect(kinds.filter((k) => k === "far")).toHaveLength(1);
  });
  it("gives its service back to a landing at once and goes on afterwards", async () => {
    fetcher.mockImplementation(slow(6_000));
    const far = askFar(FAR, visitor("f"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(what(0)).toBe("far");
    const maps = [0, 1].map((i) => askMap(NANTES, visitor(`m${i}`)));
    await vi.advanceTimersByTimeAsync(10);
    expect(fetcher.mock.calls.map((_, i) => what(i))).toEqual(["far", "map", "map"]);
    expect(fetcher.mock.calls[0][1].signal!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);
    await Promise.all(maps);
    expect(await far).toMatchObject({ elements: [{ id: 1 }] });
    // The service did nothing wrong: it is not left alone for that.
    expect(what(fetcher.mock.calls.length - 1)).toBe("far");
  });
  it("does not go on for ever where landings keep coming, and gives the price back only if nobody was asked", async () => {
    let paid = 0;
    const pay = () => { paid++; return () => { paid--; }; };
    fetcher.mockImplementation(slow(9_000));
    let stop = false;
    const crowd = (async () => { for (let i = 0; !stop; i++) { void askMap(NANTES, visitor(`c${i}`)).catch(() => {}); await new Promise((r) => setTimeout(r, 3_000)); } })();
    await vi.advanceTimersByTimeAsync(7_000);
    const far = askFar(FAR, visitor("f"), pay).catch((e: BlockError) => e);
    expect(paid).toBe(1);
    await vi.advanceTimersByTimeAsync(LIMITS.farPatienceMs + 1_000);
    expect(await far).toMatchObject({ status: 503, retryAfterS: expect.any(Number) });
    expect(paid).toBe(0);
    stop = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await crowd;
  });
  it("has places of its own, one for each visitor, and none in the queue of the landings", async () => {
    fetcher.mockImplementation(slow(5_000));
    const all = Array.from({ length: LIMITS.farWaiting }, (_, i) => askFar(FAR, visitor(`f${i}`)).catch(() => {}));
    await expect(askFar(FAR, visitor("f0"))).rejects.toMatchObject({ status: 429 });
    await expect(askFar(FAR, visitor("more"))).rejects.toMatchObject({ status: 503 });
    const landings = Array.from({ length: LIMITS.mapWaiting }, (_, i) => askMap(NANTES, visitor(`m${i}`)).then(() => 1, () => 0));
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await Promise.all(landings)).reduce((a: number, b) => a + b, 0)).toBe(LIMITS.mapWaiting);
    await Promise.all(all);
  });
  it("keeps half of each service's share for the landings", async () => {
    fetcher.mockImplementation(async (_u, init) => (String(init.body).includes("tree") ? answer(tree(5)) : answer(street, tower)));
    let got = 0;
    for (let i = 0; i < 200; i++) await Promise.race([askFar(FAR, visitor("f")).then(() => { got++; }), vi.advanceTimersByTimeAsync(LIMITS.farPatienceMs + 500)]).catch(() => {});
    const most = Object.values(LIMITS.mapHour).reduce((a: number, b) => a + b, 0);
    expect(got).toBeLessThan(most);
    expect(await askMap(NANTES, visitor("landing"))).toMatchObject({ sure: true });
  });
  it("is not held up by landings that wait for services it can do without", async () => {
    fetcher.mockImplementation(slow(8_000));
    // Abroad: VK Maps and FOSSGIS have work, two more landings wait for them. Dresel Systems has nothing to do.
    const maps = [0, 1, 2, 3].map((i) => askMap(NANTES, visitor(`m${i}`)));
    const far = askFar(AUSTIN, visitor("f"));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(asked().filter((h) => h === "ovp.dresel.systems")).toHaveLength(1);
    expect(await far).toMatchObject({ elements: [{ id: 1 }] });
    await vi.advanceTimersByTimeAsync(40_000);
    await Promise.all(maps);
  });
  it("gets a tenth of the hour in a city where the landings use up all the rest", async () => {
    fetcher.mockImplementation(slow(1_000));
    let landed = 0, high = 0, stop = false;
    const landings = (async () => { for (let i = 0; !stop; i++) { await askMap(AUSTIN, visitor(`l${i}`)).then(() => { landed++; }, () => new Promise((r) => setTimeout(r, 1_000))); } })();
    const skyline = (async () => { for (let i = 0; !stop; i++) { await askFar(AUSTIN, visitor(`f${i}`)).then(() => { high++; }, () => new Promise((r) => setTimeout(r, 5_000))); } })();
    await vi.advanceTimersByTimeAsync(3_600_000);
    stop = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([landings, skyline]);
    const hour = Object.values(LIMITS.mapHour).reduce((a: number, b) => a + b, 0);
    expect(landed + high).toBeLessThanOrEqual(hour + 20);
    expect(high).toBeGreaterThan(10);
    expect(high).toBeLessThanOrEqual(hour / 10 + 5);
  }, 30_000);
  it("says when a square is too much for one question", async () => {
    fetcher.mockImplementation(async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [], remark: "runtime error: Query timed out in \"query\"" }));
    await expect(askFar(FAR, visitor("f"))).rejects.toMatchObject({ status: 504, tooBig: true });
  });
});

describe("askFineGround for many", () => {
  const G = (i: number) => ({ epsg: 32614, gx: 776 + i, gy: 4186 });
  it("lets one address hold a few places and stays under its hour", async () => {
    fetcher.mockImplementation(async () => { await new Promise((ok) => setTimeout(ok, 1_000)); return new Response("", { status: 429 }); });
    const mine = Array.from({ length: LIMITS.fineEach }, (_, i) => askFineGround(G(i), visitor("many")).catch((e: unknown) => e));
    await expect(askFineGround(G(9), visitor("many"))).rejects.toMatchObject({ status: 429 });
    const other = askFineGround(G(10), visitor("one")).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(200_000);
    await Promise.all([...mine, other]);
    forgetRests();
    fetcher.mockReset();
    fetcher.mockImplementation(async (url) => {
      const [x, , , y] = new URL(url).searchParams.get("bbox")!.split(",").map(Number);
      return new Response(tiff(401, () => 150, { x, y, step: 2 }));
    });
    let good = 0;
    for (let i = 0; i < LIMITS.fineHour; i++) await askFineGround(G(i), visitor(`${i}`)).then(() => good++, (e) => expect(e).toMatchObject({ status: 503 }));
    expect(good).toBe(LIMITS.fineHour / 6);
  }, 20_000);
});

describe("the line for the fine ground", () => {
  const G = (i: number) => ({ epsg: 32614, gx: 776 + i, gy: 4186 });
  const heights = (url: string) => {
    const [x, , , y] = new URL(url).searchParams.get("bbox")!.split(",").map(Number);
    return new Response(tiff(401, () => 150, { x, y, step: 2 }));
  };
  const slow = (ms: number) => fetcher.mockImplementation(async (url) => { await new Promise((ok) => setTimeout(ok, ms)); return heights(url); });

  it("gives the price back to whoever leaves it unasked, and lets the service go on", async () => {
    let paid = 0;
    const pay = () => { paid++; return () => { paid--; }; };
    slow(20_000);
    const all = Array.from({ length: LIMITS.fineLanes + 4 }, (_, i) => askFineGround(G(i), visitor(`${i}`), pay).then(() => "came", (e: BlockError) => e.status));
    expect(paid).toBe(LIMITS.fineLanes + 4);
    await vi.advanceTimersByTimeAsync(LIMITS.fineTotalMs - LIMITS.fineLeastMs + 1);
    expect(paid).toBe(4);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await Promise.all(all)).toEqual(["came", "came", "came", "came", 503, 503]);
    expect(fetcher).toHaveBeenCalledTimes(4);
    // No rest was called for, and no place in the line was lost.
    slow(1_000);
    const after = Array.from({ length: LIMITS.fineLanes + 2 }, (_, i) => askFineGround(G(20 + i), visitor(`${i}`)));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await Promise.all(after)).toHaveLength(LIMITS.fineLanes + 2);
  });

  it("takes a newcomer from elsewhere when one network has filled it", async () => {
    slow(1_000);
    const many = Array.from({ length: LIMITS.fineLanes + LIMITS.fineWaiting }, (_, i) => askFineGround(G(i), visitor(`net:${i}`)).then(() => "came", (e: BlockError) => e.status));
    await expect(askFineGround(G(30), visitor("net:x"))).rejects.toMatchObject({ status: 503 });
    const newcomer = askFineGround(G(31), visitor("other:1"));
    await vi.advanceTimersByTimeAsync(4_000);
    expect((await newcomer).net.z[0]).toBe(150);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await Promise.all(many)).filter((e) => e !== "came")).toEqual([503]);
  });
});

describe("askFineGround", () => {
  const G = { epsg: 32614, gx: 776, gy: 4186 };
  const good = () => new Response(tiff(401, () => 150, { x: 620_799, y: 3_349_601, step: 2 }));
  it("tries again after the gateway gives up", async () => {
    fetcher.mockResolvedValueOnce(new Response("<html>", { status: 502 })).mockImplementation(async () => good());
    const p = askFineGround(G);
    await vi.advanceTimersByTimeAsync(1_100);
    expect((await p).net.z[0]).toBe(150);
    const url = new URL(fetcher.mock.calls[1][0]);
    expect(url.origin + url.pathname).toBe("https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ bbox: "620799,3348799,621601,3349601", size: "401,401", bboxSR: "32614", imageSR: "32614", pixelType: "F32" });
  });
  it("rests after a refusal and does not take another place's heights", async () => {
    fetcher.mockImplementation(async () => new Response(tiff(401, () => 150, { x: 0, y: 0, step: 2 })));
    const wrong = askFineGround(G).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await wrong).toMatchObject({ status: 502 });
    forgetRests();
    fetcher.mockReset();
    fetcher.mockImplementation(async () => new Response("", { status: 429 }));
    await expect(askFineGround(G)).rejects.toMatchObject({ status: 502 });
    await expect(askFineGround(G)).rejects.toMatchObject({ status: 503 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
