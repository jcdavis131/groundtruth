// How finished cells lie in the store all server processes share. This runs Next's own unstable_cache and not a
// stand-in: Next puts the text of the wrapped function into the key, and that text is what a new build changes.

import { beforeEach, expect, it, vi } from "vitest";

const store = await vi.hoisted(async () => {
  // Outside of a server Next takes this class and the store itself from the global object.
  Object.assign(globalThis, { AsyncLocalStorage: (await import("node:async_hooks")).AsyncLocalStorage });
  const files = new Map<string, { value: unknown; tags: string[] }>();
  const cache = {
    generateSimpleCacheKey: async (name: string) => name,
    get: async (name: string) => (files.has(name) ? { isStale: false, value: files.get(name)!.value } : null),
    set: async (name: string, value: unknown, { tags }: { tags: string[] }) => void files.set(name, { value, tags }),
  };
  return { files, cache };
});
vi.mock("@/lib/server/upstream", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/upstream")>();
  return { ...real, polite: <T,>(_n: string, _i: number, _b: number, run: () => Promise<T>) => run() };
});

import { encode, png } from "./__tests__/files";
import { buildCell, forgetCells, visitorOf } from "./service";
import { forgetRests } from "./sources";

const CELL = { cx: -9399, cy: 3363 };
const both = async () => [await buildCell(CELL, "scene", visitorOf(new Request("http://localhost"))), await buildCell(CELL, "ground", visitorOf(new Request("http://localhost")))];
const dataOf = (r: { body: string }) => JSON.parse(r.body).data;
const lamp = { type: "node", id: 1, lat: 30.27, lon: -97.74, tags: { highway: "street_lamp" } };
const tile = new Uint8Array(png(256, () => encode(150)));
let mapDate: number;
const fetcher = vi.fn(async (url: string) => (url.includes("interpreter")
  ? Response.json({ osm3s: { timestamp_osm_base: new Date(mapDate).toISOString().replace(/\.\d+/, "") }, elements: [lamp] })
  : new Response(tile, { headers: { "x-amz-meta-x-imagery-sources": "srtm/x.tif" } })));

beforeEach(() => {
  vi.stubEnv("VERCEL", "1");
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("__incrementalCache", store.cache);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mapDate = Date.now() - 3_600_000;
  store.files.clear();
  forgetCells();
  forgetRests();
});

it("files a cell under a name that no build can change", async () => {
  await both();
  // Whoever has to change these lines empties the store at the next deploy.
  expect([...store.files.keys()]).toEqual(["world-cell-world-cell-1,scene/-9399/3363-[]", "world-cell-world-cell-1,ground/-9399/3363-[]"]);
});

it("marks every cell with 'world-cell' and its own key, so that it can be thrown away", async () => {
  await both();
  const tags = [...store.files.values()].map((f) => f.tags);
  expect(tags).toEqual([["world-cell", "scene/-9399/3363"], ["world-cell", "ground/-9399/3363"]]);
  // Next leaves out a tag above 256 characters, and joins them with commas.
  for (const tag of tags.flat()) expect(tag).toMatch(/^[a-z\d/-]{1,256}$/);
});

it("answers another process from the store when no service can be reached", async () => {
  const before = await both();
  forgetCells();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
  expect((await both()).map(dataOf)).toEqual(before.map(dataOf));
});

it("does not keep an old copy of the map", async () => {
  mapDate = Date.now() - 60 * 86_400_000;
  expect(dataOf((await both())[0]).notes).toContainEqual(expect.stringMatching(/old copy/));
  expect([...store.files.keys()].join()).not.toContain("scene/");
});

it("builds the cell all the same when there is no store", async () => {
  vi.stubGlobal("__incrementalCache", undefined);
  expect((await both()).map((r) => dataOf(r).cell)).toEqual([CELL, CELL]);
  expect(store.files.size).toBe(0);
});
