import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boxAround } from "./grid";
import { askFineGround, askMap, BlockError, forgetRests, LIMITS, mapOrder } from "./sources";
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
const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const asked = () => fetcher.mock.calls.map(([u]) => new URL(u).host);
/** Never answers, but gives up when told to. */
const silent = (init: RequestInit) => new Promise<Response>((_ok, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)));

beforeEach(() => {
  vi.useFakeTimers();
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
    const all = Array.from({ length: LIMITS.mapWaiting }, () => askMap(AUSTIN));
    await expect(askMap(AUSTIN)).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(20_000);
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
