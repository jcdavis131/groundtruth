import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterHover, blocksAround, forgetWarm, groundTiles, warmBlocks, warmCode, warmGround, warmHover } from "./cityWarm";

const AUSTIN = { lat: 30.26826, lon: -97.74286 };
const asked: Array<{ url: string; init: RequestInit & { priority?: string } }> = [];
let answer: (url: string) => Response | Promise<Response>;
const ok = () => new Response("{}", { status: 200 });

beforeEach(() => {
  vi.useFakeTimers();
  asked.length = 0;
  answer = ok;
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    asked.push({ url, init });
    return new Promise<Response>((done, fail) => {
      init.signal?.addEventListener("abort", () => fail(new DOMException("stop", "AbortError")));
      void Promise.resolve(answer(url)).then(done, fail);
    });
  });
});
afterEach(() => {
  forgetWarm();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the blocks of a landing", () => {
  it("starts with the square that holds the spot, then the eight round it", () => {
    const all = blocksAround(AUSTIN);
    expect(all).toHaveLength(9);
    // Congress and 6th: 620,923 m east, 3,349,180 m north in zone 14.
    expect(all[0]).toEqual({ epsg: 32614, bx: 1552, by: 8372 });
    expect(new Set(all.map((b) => `${b.bx},${b.by}`)).size).toBe(9);
    for (const b of all) expect(Math.max(Math.abs(b.bx - 1552), Math.abs(b.by - 8372))).toBeLessThanOrEqual(1);
  });

  it("is empty where the grid ends", () => {
    expect(blocksAround({ lat: 88, lon: 0 })).toEqual([]);
  });

  it("asks for the first ground and the square itself at once, and is ready when both are in", async () => {
    let release = () => {};
    answer = (url) => (url.includes("stage") ? ok() : new Promise((done) => { release = () => done(ok()); }));
    let ready: boolean | null = null;
    void warmBlocks(AUSTIN, new AbortController().signal).then((r) => { ready = r; });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.map((a) => a.url)).toEqual(["/api/world/block?epsg=32614&bx=1552&by=8372&stage=first", "/api/world/block?epsg=32614&bx=1552&by=8372"]);
    expect(asked.every((a) => a.init.priority === "high")).toBe(true);
    expect(ready).toBeNull();
    release();
    answer = ok;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toBe(true);
    // The neighbours follow, two at a time, behind everything else the page loads.
    await vi.advanceTimersByTimeAsync(100);
    expect(asked).toHaveLength(2 + 8 * 2);
    expect(asked.slice(2).every((a) => a.init.priority === "low")).toBe(true);
  });

  it("asks for nothing twice", async () => {
    const { signal } = new AbortController();
    await warmBlocks(AUSTIN, signal);
    await vi.advanceTimersByTimeAsync(100);
    const n = asked.length;
    expect(await warmBlocks(AUSTIN, signal)).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(asked).toHaveLength(n);
  });

  it("waits as long as a busy service asks, tries again, and leaves the neighbours alone meanwhile", async () => {
    answer = () => new Response("{}", { status: 503, headers: { "Retry-After": "3" } });
    let ready: boolean | null = null;
    void warmBlocks(AUSTIN, new AbortController().signal).then((r) => { ready = r; });
    await vi.advanceTimersByTimeAsync(2900);
    expect(asked).toHaveLength(2);
    answer = ok;
    await vi.advanceTimersByTimeAsync(200);
    expect(ready).toBe(true);
  });

  it("gives up after a second failure, and says so", async () => {
    answer = () => new Response("{}", { status: 502 });
    const ready = warmBlocks(AUSTIN, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await ready).toBe(false);
    expect(asked).toHaveLength(4);
  });

  it("stops when the visitor turns back", async () => {
    answer = () => new Promise(() => {});
    const stop = new AbortController();
    const ready = warmBlocks(AUSTIN, stop.signal);
    stop.abort();
    expect(await ready).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toHaveLength(2);
  });
});

describe("the ground of the last view", () => {
  it("is asked for coarse to fine round the spot, from the map's own source, and stops with the dive", async () => {
    const urls = groundTiles(AUSTIN);
    expect(urls).toHaveLength(2 * 4 + 3 * 9);
    // Congress and 6th in the usual tile grid.
    expect(urls).toContain("https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/18/107928/59897");
    const stop = new AbortController();
    answer = () => new Promise(() => {});
    warmGround(AUSTIN, stop.signal);
    expect(asked).toHaveLength(4);
    stop.abort();
    await vi.advanceTimersByTimeAsync(100);
    expect(asked).toHaveLength(4);
    expect(groundTiles({ lat: 89, lon: 0 })).toEqual([]);
    expect(groundTiles({ lat: 10, lon: 179.9999 }).every((u) => !/-|NaN/.test(u.split("/tile/")[1]))).toBe(true);
  });
});

describe("while the visitor only points", () => {
  it("asks for one square, once the pointer rests on it", async () => {
    warmHover(() => AUSTIN);
    warmHover(() => ({ ...AUSTIN, lat: 30.28 }));
    await vi.advanceTimersByTimeAsync(200);
    expect(asked).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(400);
    expect(asked).toHaveLength(1);
    expect(asked[0].init.priority).toBe("low");
    // The same square again costs nothing.
    warmHover(() => ({ ...AUSTIN, lat: 30.28001 }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(asked).toHaveLength(1);
  });

  it("never more than one every two seconds, and not after it is over", async () => {
    for (let i = 0; i < 20; i++) {
      warmHover(() => ({ lat: 30 + i * 0.01, lon: -97.7 }));
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(asked.length).toBeGreaterThan(2);
    expect(asked.length).toBeLessThanOrEqual(6);
    const n = asked.length;
    warmHover(() => AUSTIN);
    afterHover();
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toHaveLength(n);
  });

  it("asks for nothing beside the globe", async () => {
    warmHover(() => null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toHaveLength(0);
  });

  it("asks for nothing when the visitor saves data", async () => {
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    warmHover(() => AUSTIN);
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toHaveLength(0);
  });
});

describe("the page's code", () => {
  const page = `<html><head><link rel="stylesheet" href="/_next/a.css"><link rel="preload" as="fetch" href="/city/core.wasm" crossorigin>
    <script src="/city/page.js" type="module"></script><script src="https://other.example/x.js"></script><script>1</script></head></html>`;
  const added: Array<Record<string, string>> = [];
  beforeEach(() => {
    added.length = 0;
    vi.stubGlobal("location", { origin: "https://map.example", href: "https://map.example/" });
    vi.stubGlobal("document", { createElement: () => ({}), head: { append: (l: Record<string, string>) => added.push(l) } });
  });

  it("reads which files the page needs from the page itself and fetches this site's own ahead", async () => {
    answer = () => new Response(page);
    expect(await warmCode()).toBe(true);
    expect(asked[0].url).toBe("/city");
    expect(added.map((l) => [l.rel, l.href, l.as])).toEqual([
      ["prefetch", "https://map.example/_next/a.css", "style"],
      ["prefetch", "https://map.example/city/core.wasm", "fetch"],
      ["prefetch", "https://map.example/city/page.js", "script"],
    ]);
    expect(await warmCode()).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it("knows when there is no page to go to, and asks again next time", async () => {
    answer = () => new Response("no", { status: 404 });
    expect(await warmCode()).toBe(false);
    answer = () => new Response(page);
    expect(await warmCode()).toBe(true);
  });
});
