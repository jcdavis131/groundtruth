import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encode, png } from "./__tests__/files";
import { windowOf } from "./grid";
import { coarseTilesFor, tileKey, tilesFor } from "./ground";
import { askGround, askMap, CellError, forgetHours, forgetRests, LIMITS, mapOrder } from "./sources";

/** How long the gate that other routes share holds a question up. */
const gate = vi.hoisted(() => ({ ms: 0 }));
vi.mock("@/lib/server/upstream", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/upstream")>();
  return { ...real, polite: async <T,>(_n: string, _i: number, _b: number, run: () => Promise<T>) => {
    if (gate.ms) await new Promise((r) => setTimeout(r, gate.ms));
    return run();
  } };
});

const AUSTIN = windowOf({ cx: -9399, cy: 3363 });
const NANTES = windowOf({ cx: -116, cy: 5246 });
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
  gate.ms = 0;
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

  it("rests longer after each further 504, up to five minutes", async () => {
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
    expect(gaps.slice(0, 4)).toEqual([4, 12, 36, 108]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(302);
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
    const refused = (await Promise.all(all)).filter((r) => r instanceof CellError);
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
    const there = Array.from({ length: LIMITS.mapWaiting }, (_, i) => askMap(NANTES, visitor(`there ${i}`, 4)).then(() => "came", (e: CellError) => e.status));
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
    await expect(askMap(AUSTIN)).rejects.toBeInstanceOf(CellError);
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

  it("says when a cell is too much for one question", async () => {
    fetcher.mockImplementation(async () => Response.json({ osm3s: { timestamp_osm_base: AT }, elements: [], remark: "runtime error: Query timed out in \"query\"" }));
    await expect(askMap(AUSTIN)).rejects.toMatchObject({ status: 504, tooBig: true });
    expect(asked()).toEqual(["ovp.dresel.systems"]);
    // It may only have too much to do: the next question goes elsewhere for some seconds.
    fetcher.mockReset();
    fetcher.mockImplementation(async () => answer(tree(1)));
    await askMap(AUSTIN);
    expect(asked()).toEqual(["maps.vk.com"]);
    vi.setSystemTime(Date.now() + LIMITS.restMs);
    await askMap(AUSTIN);
    expect(asked()).toEqual(["maps.vk.com", "ovp.dresel.systems"]);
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

  it("does not begin what cannot be done in the time that is left", async () => {
    await expect(askMap(AUSTIN, visitor("late"), undefined, Date.now() + 5_000)).rejects.toMatchObject({ status: 503, retryAfterS: expect.any(Number) });
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockImplementation((_u, init) => silent(init));
    const p = askMap(NANTES, visitor("soon"), undefined, Date.now() + 13_000).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(13_001);
    expect(await p).toMatchObject({ status: 504 });
  });

  describe("with little time left", () => {
    /** What the visitor has paid, and how and after how many ms the question ended; `at` is -1 until then. */
    const ask = (ms: number, smallest = false, box = NANTES) => {
      const from = Date.now();
      const q = { paid: 0, at: -1, end: undefined as unknown };
      const settle = (end: unknown) => { q.end = end; q.at = Date.now() - from; };
      askMap(box, visitor("late"), () => { q.paid++; return () => { q.paid--; }; }, from + ms, smallest).then(settle, settle);
      return q;
    };
    const slow = (ms: number, reply: () => Response) => new Promise<Response>((ok) => setTimeout(() => ok(reply()), ms));

    it("starts a question with just enough time, and takes no price for one with less", async () => {
      fetcher.mockImplementation(async () => answer(tree(1)));
      for (const [least, smallest] of [[LIMITS.mapLeastMs, false], [LIMITS.mapLeastPartMs, true]] as const) {
        fetcher.mockClear();
        const less = ask(least - 1, smallest);
        await vi.advanceTimersByTimeAsync(0);
        expect(less).toMatchObject({ paid: 0, at: 0, end: { status: 503, message: expect.stringMatching(smallest ? /in parts/ : /no map service had a turn/i) } });
        expect(fetcher).not.toHaveBeenCalled();
        const enough = ask(least, smallest);
        await vi.advanceTimersByTimeAsync(0);
        expect(enough).toMatchObject({ paid: 1, end: { sure: true } });
      }
    });

    it("sends nobody away to make room for a question without time", async () => {
      fetcher.mockImplementation(() => slow(1_000, () => answer(tree(5))));
      const there = Array.from({ length: LIMITS.mapWaiting }, (_, i) => askMap(NANTES, visitor(`there ${i}`, 4)));
      const late = ask(LIMITS.mapLeastMs - 1);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(late).toMatchObject({ at: 0, end: { status: 503 } });
      expect(await Promise.all(there)).toHaveLength(LIMITS.mapWaiting);
    });

    it("ends a question that stood in line too long, at once, with its price back and no service asked", async () => {
      fetcher.mockImplementation(() => slow(10_000, () => answer(tree(5))));
      const before = [askMap(NANTES, visitor("a")), askMap(NANTES, visitor("b"))]; // one at each service
      const late = ask(LIMITS.mapLeastMs + 4_000);
      expect(late).toMatchObject({ paid: 1, at: -1 });
      await vi.advanceTimersByTimeAsync(4_500);
      expect(late).toMatchObject({ paid: 0, at: 4_500, end: { status: 503, retryAfterS: 9, message: expect.stringMatching(/no map service had a turn/i) } });
      expect(fetcher).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5_500);
      expect(await Promise.all(before)).toMatchObject([{ sure: true }, { sure: true }]);
    });

    it("waits for the next bit of the hour's share only when that comes in time", async () => {
      fetcher.mockImplementation(async () => answer(tree(3)));
      for (let i = 0; i < (LIMITS.mapHour.vk + LIMITS.mapHour.de) / 6; i++) await askMap(NANTES);
      const nextBit = 3_600_000 / (LIMITS.mapHour.vk * 5 / 6);
      const late = ask(LIMITS.mapLeastMs + nextBit - 1_000);
      const early = ask(LIMITS.mapLeastMs + nextBit + 1_000);
      await vi.advanceTimersByTimeAsync(0);
      expect(late).toMatchObject({ paid: 0, at: 0, end: { status: 503, message: expect.stringContaining("resting") } });
      expect(early.at).toBe(-1);
      await vi.advanceTimersByTimeAsync(nextBit + 500);
      expect(early).toMatchObject({ paid: 1, end: { sure: true } });
    });

    it("asks no further service after a failure, and says that they were too slow", async () => {
      fetcher.mockImplementation((url) => (url.includes("vk") ? slow(2_000, () => new Response("", { status: 504 })) : Promise.resolve(answer(tree(2)))));
      const late = ask(LIMITS.mapLeastMs + 1_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(late).toMatchObject({ paid: 1, at: 2_000, end: { status: 504, message: expect.stringContaining("too slow") } });
      expect(asked()).toEqual(["maps.vk.com"]);
      // With more time the second service has its turn, as ever.
      forgetRests();
      const early = ask(LIMITS.mapLeastMs + 2_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(early).toMatchObject({ paid: 1, at: 2_000, end: { sure: true, elements: [{ id: 2 }] } });
    });

    it("sends no second service after a slow one, and still takes what the slow one brings", async () => {
      fetcher.mockImplementation((url) => (url.includes("dresel") ? slow(11_000, () => answer(tree(1))) : Promise.resolve(answer(tree(2)))));
      const late = ask(LIMITS.mapLeastMs + LIMITS.raceAfterMs - 1, false, AUSTIN);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(late).toMatchObject({ at: 11_000, end: { service: "Dresel Systems", sure: true } });
      expect(asked()).toEqual(["ovp.dresel.systems"]);
    });

    it("gives what it has, when that is an empty place on one service's word", async () => {
      fetcher.mockImplementation(() => slow(2_000, () => answer()));
      const late = ask(LIMITS.mapLeastMs + 1_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(late).toMatchObject({ paid: 1, at: 2_000, end: { elements: [], sure: false } });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("asks for a part of a full cell as late as before", async () => {
      fetcher.mockImplementation(() => slow(4_000, () => answer(tree(5))));
      const first = [ask(20_000, true), ask(20_000, true)];
      const part = ask(LIMITS.mapLeastPartMs + 4_000, true);
      const late = ask(LIMITS.mapLeastPartMs + 3_000, true);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(first.concat(part)).toMatchObject([{ at: 4_000 }, { at: 4_000 }, { at: 8_000, paid: 1, end: { sure: true } }]);
      expect(late).toMatchObject({ paid: 0, end: { status: 503, message: expect.stringMatching(/in parts/) } });
      expect(fetcher).toHaveBeenCalledTimes(3);
    });

    it("counts nothing, for the visitor or for the hour, when the gate held it up too long", async () => {
      fetcher.mockImplementation(async () => answer(tree(3)));
      gate.ms = 2_000;
      const late = ask(LIMITS.mapLeastMs + 1_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(late).toMatchObject({ paid: 0, at: 2_000, end: { status: 503 } });
      expect(fetcher).not.toHaveBeenCalled();
      gate.ms = 0;
      // All that VK Maps may be asked at once is still there, and it does not rest: it did nothing wrong.
      for (let i = 0; i < LIMITS.mapHour.vk / 6; i++) await askMap(NANTES);
      expect(new Set(asked())).toEqual(new Set(["maps.vk.com"]));
    });
  });
});

describe("askGround", () => {
  const HERE = { cx: -9399, cy: 3363 };
  const FAR_NORTH = { cx: -1066, cy: 7127 };
  const tile = (h: number, sources = "srtm/x.tif") => new Response(new Uint8Array(png(256, () => encode(h))), { headers: { "x-amz-meta-x-imagery-sources": sources } });
  const zoom = (url: string) => Number(new URL(url).pathname.split("/").at(-3));

  it("reads each tile once, also for the neighbour", async () => {
    fetcher.mockImplementation(async () => tile(150));
    const a = await askGround(HERE);
    expect(a).toMatchObject({ zooms: [14], ground: { width: 117, height: 117 } });
    expect(new Set(a.ground.elevationsM)).toEqual(new Set([150]));
    await askGround({ ...HERE, cx: HERE.cx + 1 });
    const all = new Set([...tilesFor(HERE), ...tilesFor({ ...HERE, cx: HERE.cx + 1 })].map(tileKey));
    expect(fetcher).toHaveBeenCalledTimes(all.size);
  });
  it("goes to coarser tiles where the fine ones do not count from the sea", async () => {
    fetcher.mockImplementation(async (url) => (zoom(url) === 14 ? tile(71, "pgdc_5m/x.tif") : tile(5, "gmted/x.tif")));
    const a = await askGround(FAR_NORTH);
    expect(a.zooms).toEqual([10]);
    expect(new Set(a.ground.elevationsM)).toEqual(new Set([5]));
    expect(fetcher).toHaveBeenCalledTimes(tilesFor(FAR_NORTH).length + coarseTilesFor(tilesFor(FAR_NORTH), 10).length);
  });
  it("tries a tile twice after a server error, once after a refusal, and does not keep a failure", async () => {
    let n = 0;
    fetcher.mockImplementation(async () => (n++ ? tile(150) : new Response("", { status: 503 })));
    expect((await askGround(HERE)).ground.elevationsM[0]).toBe(150);
    forgetRests();
    fetcher.mockReset();
    fetcher.mockImplementation(async () => new Response("", { status: 403 }));
    await expect(askGround(HERE)).rejects.toMatchObject({ status: 502 });
    expect(fetcher).toHaveBeenCalledTimes(tilesFor(HERE).length);
    fetcher.mockImplementation(async () => tile(150));
    expect((await askGround(HERE)).ground.elevationsM[0]).toBe(150);
  });
  it("does not take a picture of something else for heights", async () => {
    fetcher.mockImplementation(async () => new Response("<html>"));
    await expect(askGround(HERE)).rejects.toMatchObject({ status: 502 });
  });
});
