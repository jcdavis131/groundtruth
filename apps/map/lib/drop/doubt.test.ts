import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

// The built map reader in public/city against what /api/world/block says about its own answers. The two are made in
// different places, so this is where they have to fit: an answer the route doubts must not stay in a visitor's browser.
type Kept = { at: number; data: ArrayBufferView };
type Shelf = { get(key: string, days: number): Promise<Kept | null>; put(key: string, data: ArrayBufferView): Promise<void>; drop(key: string): Promise<void> };
type Core = { open(o: object): Core; city(lat: number, lon: number): { start: [number, number] } };
type Host = { step(state: object): void };
type Built = { Core: { load(from: WebAssembly.Module): Promise<Core> }; Host: new (core: Core, o: { ask: (url: string) => Promise<Response>; shelf: Shelf; site: string; still: boolean; clock: () => number }) => Host };

const dir = join(__dirname, "../../public/city");
const HOUR = 3_600_000;
const PLACE = { lat: 46.948, lon: 7.4474 };
const NOTES = {
  unsure: "One map service says that nothing is here; no second one could confirm it.",
  old: "This is an old copy of the map, dated 2026-10-01; no service had a newer one.",
};

let built: Built;
let wasm: WebAssembly.Module;
beforeAll(async () => {
  built = (await import(/* @vite-ignore */ pathToFileURL(join(dir, "scout.js")).href)) as Built;
  wasm = await WebAssembly.compile(readFileSync(join(dir, "scout.wasm")));
});

/** One browser: its store and its clock stay from visit to visit. */
function browser() {
  const kept = new Map<string, Kept>();
  const b = { now: Date.parse("2026-12-23T12:00:00Z"), says: "whole" as "whole" | "unsure" | "old", kept, visit };
  const shelf: Shelf = {
    get: async (key, days) => { const v = kept.get(key); return v && b.now - v.at < days * 24 * HOUR ? v : null; },
    put: async (key, data) => void kept.set(key, { at: b.now, data }),
    drop: async (key) => void kept.delete(key),
  };
  const reply = () => {
    const note = b.says === "whole" ? null : NOTES[b.says];
    const { lat, lon } = PLACE;
    const house = [[0, 0], [0, 2e-4], [1e-4, 2e-4], [1e-4, 0], [0, 0]].map(([a, o]) => ({ lat: lat + a, lon: lon + o }));
    return JSON.stringify({ data: {
      schema: "arxiviq.block/1", status: note ? "partial" : "ready", gaps: note ? [{ what: "map", why: "source", note }] : [],
      osm: { osm3s: { timestamp_osm_base: b.says === "old" ? "2026-10-01T00:00:00Z" : "2026-12-23T07:00:00Z" }, elements: b.says === "unsure" ? [] : [{ type: "way", id: 1, tags: { building: "yes" }, geometry: house }] },
      ground: { status: "ready", n: 81, stepM: 5, baseM: 540, cm: Array(81 * 81).fill(0) },
    } });
  };
  /** So many seconds in the city; the number of questions to the block route. */
  async function visit(seconds: number): Promise<number> {
    let asked = 0;
    const core = (await built.Core.load(wasm)).open({ ...PLACE, site: "", far: false, facts: false, blocks: true });
    const ask = async (url: string) => {
      if (!String(url).includes("/api/world/block")) return new Response("", { status: 404 });
      asked++;
      return new Response(reply(), { headers: { "content-type": "application/json" } });
    };
    const host = new built.Host(core, { ask, shelf, site: "", still: true, clock: () => b.now });
    const at = core.city(PLACE.lat, PLACE.lon).start;
    for (let i = 0; i < seconds; i++) {
      host.step({ at, v: [0, 0], mode: "walk", weather: false, aircraft: false });
      b.now += 1000;
      for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r));
    }
    return asked;
  }
  return b;
}

describe("what a visitor's browser keeps of an answer the map route itself doubts", () => {
  it("asks again on the next visit when one service alone said that nothing is here", async () => {
    const b = browser();
    b.says = "unsure";
    const first = await b.visit(20);
    expect(first).toBeGreaterThan(0);
    expect([...b.kept.keys()]).toEqual([]);
    b.says = "whole";
    expect(await b.visit(20)).toBe(first);
  });
  it("uses an old copy of the map for an hour, not for a week", async () => {
    const b = browser();
    b.says = "old";
    const first = await b.visit(20);
    expect(first).toBeGreaterThan(0);
    b.now += HOUR / 2;
    expect(await b.visit(20)).toBe(0);
    b.now += HOUR;
    b.says = "whole";
    expect(await b.visit(60)).toBe(first);
  });
  it("keeps a whole answer: no question three days later", async () => {
    const b = browser();
    expect(await b.visit(20)).toBeGreaterThan(0);
    b.now += 72 * HOUR;
    expect(await b.visit(20)).toBe(0);
  });
});
