import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadWorldScene } from "@/lib/liveWorld/sceneSource";
import { polite, UpstreamError } from "@/lib/server/upstream";
import { boxAround } from "./grid";
import { askMap, BlockError, forgetRests, LIMITS } from "./sources";

// /api/world/scene serves the live page at /drop from two of the map services this route asks too, through the same
// gates. Here nothing between the two is replaced, only the services.

const AT = "2026-12-23T07:00:00Z";
const NANTES = boxAround(32630, 606_400, 5_230_400, 800);
const AUSTIN = boxAround(32614, 620_800, 3_348_800, 800);
const visitor = (name: string) => ({ name, had: 0 });
const sent: { at: number; host: string; scene: boolean }[] = [];
let reply: (host: string, scene: boolean) => Response | null;
let day = Date.parse(AT);
const inAnyHour = (l: number[]) => Math.max(0, ...l.map((t, i) => l.filter((u, k) => k >= i && u < t + 3_600_000).length));
const times = (host: string, scene?: boolean) => sent.filter((s) => s.host.includes(host) && (scene === undefined || s.scene === scene)).map((s) => s.at);

beforeEach(() => {
  // The gates belong to the whole process, so each test has a day of its own.
  vi.useFakeTimers({ now: (day += 86_400_000) });
  vi.stubEnv("VERCEL", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  sent.length = 0;
  reply = () => null;
  forgetRests();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const scene = !String((init.body as URLSearchParams).get("data")).includes("building:part");
    const host = new URL(url).host;
    sent.push({ at: Date.now(), host, scene });
    await new Promise((r) => setTimeout(r, 500));
    const osm3s = { timestamp_osm_base: new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z/, "Z") };
    return reply(host, scene) ?? Response.json({ osm3s, elements: scene ? [] : [{ type: "node", id: 1, lat: 1, lon: 1, tags: { natural: "tree" } }] });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

let n = 0;
/** One cell of the live page: a street question and a building question. */
const cell = () => {
  const lon = -97.7 + ++n / 100;
  return loadWorldScene({ center: [lon, 30.3], radius: 560, bbox: [lon - 0.005, 30.295, lon + 0.005, 30.305] } as unknown as Parameters<typeof loadWorldScene>[0]);
};

it("counts the other route's questions against the hour, without ever refusing one", async () => {
  // A cell a minute: 120 questions an hour. Beside it more city squares than there is room for.
  const cells: Promise<unknown>[] = [];
  const blocks: Promise<unknown>[] = [];
  for (let i = 0; i < 2 * 900; i++) {
    if (i % 15 === 0) cells.push(cell());
    blocks.push(askMap(NANTES, visitor(`${i}`)).catch(() => {}));
    await vi.advanceTimersByTimeAsync(4_000);
  }
  await vi.advanceTimersByTimeAsync(60_000);
  await Promise.all([...cells, ...blocks]);
  expect(times("vk", true)).toHaveLength(2 * cells.length);
  expect(inAnyHour(times("vk"))).toBeLessThanOrEqual(LIMITS.mapHour.vk + 5);
  expect(inAnyHour(times("vk", false))).toBeGreaterThan(LIMITS.mapHour.vk * 0.6);
}, 20_000);

it("still gets half of what comes back when the other route asks without end", async () => {
  const all: Promise<unknown>[] = [];
  for (let i = 0; i < 1_800; i++) {
    all.push(polite("overpass-scene-vk", 2_000, 60_000, async () => {}).catch(() => {}));
    if (i % 2) all.push(askMap(NANTES, visitor(`${i}`)).catch(() => {}));
    await vi.advanceTimersByTimeAsync(4_000);
  }
  await vi.advanceTimersByTimeAsync(60_000);
  await Promise.all(all);
  const own = inAnyHour(times("vk", false));
  expect(own).toBeGreaterThan(LIMITS.mapHour.vk * 0.4);
  expect(own).toBeLessThan(LIMITS.mapHour.vk * 0.65);
}, 20_000);

it("asks elsewhere while the other route has a gate closed, and does not take that for a failure of its own", async () => {
  await polite("overpass-scene-dresel", 2_000, 60_000, async () => { throw new UpstreamError("x", 504, "slow"); }, [504]).catch(() => {});
  const p = askMap(AUSTIN);
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await p).service).toBe("VK Maps");
  expect(times("dresel")).toHaveLength(0);
  // Open again after its minute, not after rests of ours on top.
  await vi.advanceTimersByTimeAsync(58_500);
  const q = askMap(AUSTIN);
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await q).service).toBe("Dresel Systems");
});

it("says how long when every gate is closed", async () => {
  for (const gate of ["overpass-scene-vk", "overpass-block-de"]) await polite(gate, 2_000, 60_000, async () => { throw new UpstreamError("x", 429, "no"); }).catch(() => {});
  const refused = await askMap(NANTES).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(BlockError);
  expect(refused).toMatchObject({ status: 503 });
  expect((refused as BlockError).retryAfterS).toBeGreaterThan(55);
  expect(sent).toHaveLength(0);
});

it("never holds a street question of the live page back by more than the pause between two questions", async () => {
  for (let i = 0; i < LIMITS.mapWaiting; i++) void askMap(NANTES, visitor(`${i}`)).catch(() => {});
  await vi.advanceTimersByTimeAsync(3_000);
  const began = Date.now();
  const p = cell();
  await vi.advanceTimersByTimeAsync(20_000);
  await p;
  expect(times("vk", true)[0] - began).toBeLessThanOrEqual(2_000);
});
