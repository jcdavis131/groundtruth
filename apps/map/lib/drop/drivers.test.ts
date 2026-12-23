import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as search } from "@/app/api/geocode/route";
import { GET as district } from "@/app/api/world/district/route";
import { DISTRICT, forgetDistricts } from "@/lib/world/district";
import { PLACES } from "@/lib/dropin/places";
import { askDistrict, DISTRICT_RULE, follow } from "./notes";

// Everybody on the real routes in one process, with a made-up Nominatim: how long do people who search wait
// for the sake of those who drive?

const asked: { at: number; path: string }[] = [];
let run = 0;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-23T12:00:00Z") + ++run * 86_400_000 });
  vi.stubEnv("BREAKWATER_DROP_IN", "city");
  asked.length = 0;
  forgetDistricts();
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.startsWith("/api/world/district")) return district(new Request(`http://localhost${url}`));
    if (url.startsWith("/api/geocode")) return search(new NextRequest(`http://localhost${url}`));
    const u = new URL(url);
    if (u.host !== "nominatim.openstreetmap.org") throw new Error(`unexpected host ${u.host}`);
    asked.push({ at: Date.now(), path: u.pathname });
    await new Promise((r) => setTimeout(r, 300));
    return Response.json(u.pathname === "/reverse" ? { address: { suburb: "Soho", city: "London" } } : [{ display_name: "Here", lat: "1", lon: "2", type: "x" }]);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Ten minutes with `n` drivers at 50 km/h, each from another spot, and a person who searches every 20 s. */
async function tenMinutes(n: number, together: boolean) {
  const drivers = Array.from({ length: n }, (_, i) => {
    const p = PLACES[i % PLACES.length];
    let names = 0;
    const f = follow(async (at, signal) => { if (await askDistrict(at, signal)) names++; }, DISTRICT_RULE);
    // Apart: each in a part of the world where nobody has been.
    const from = together ? { lat: p.lat + run / 10, lon: p.lon } : { lat: p.lat - 5 - (i % 20) / 2, lon: p.lon + Math.floor(i / 20) / 2 };
    return { f, from, dir: i * 2.4, starts: (i * 60) / n, names: () => names };
  });
  const waits: Promise<{ ms: number; status: number }>[] = [];
  for (let t = 0; t < 600; t++) {
    for (const d of drivers) {
      if (t < d.starts) continue;
      const m = (t - d.starts) * (50 / 3.6);
      d.f.at({ lat: d.from.lat + (m * Math.cos(d.dir)) / 111_195, lon: d.from.lon + (m * Math.sin(d.dir)) / 111_195 / Math.cos((d.from.lat * Math.PI) / 180) });
    }
    if (t % 20 === 7) {
      const began = Date.now();
      waits.push(Promise.resolve(fetch(`/api/geocode?q=street ${n} ${together} ${t}`)).then((r) => ({ ms: Date.now() - began, status: r.status })));
    }
    await vi.advanceTimersByTimeAsync(1_000);
  }
  await vi.advanceTimersByTimeAsync(30_000);
  drivers.forEach((d) => d.f.stop());
  const all = await Promise.all(waits);
  return { reverse: asked.filter((a) => a.path === "/reverse").length, longest: Math.max(...all.map((w) => w.ms)), mean: all.reduce((s, w) => s + w.ms, 0) / all.length, refused: all.filter((w) => w.status !== 200).length, named: drivers.filter((d) => d.names() > 0).length };
}

it.each([[10, true], [60, true], [60, false]])("%i drivers (where others drive too: %s) take nothing from people who search", async (n, together) => {
  const r = await tenMinutes(n, together);
  if (process.env.SHOW) console.log(n, together, JSON.stringify(r));
  expect(r.refused).toBe(0);
  // The answer itself takes 0.3 s here; more than one question of a driver never lies before a person's.
  expect(r.longest).toBeLessThanOrEqual(1_400);
  expect(r.reverse).toBeGreaterThan(0);
  expect(r.reverse).toBeLessThanOrEqual(DISTRICT.hourMost / 6 + ((DISTRICT.hourMost * 5) / 6) * (630 / 3600) + 1);
  if (together) expect(r.named).toBeGreaterThan(0);
  // Never more than one a second to that service, whoever asks.
  expect(Math.min(...asked.slice(1).map((a, i) => a.at - asked[i].at))).toBeGreaterThanOrEqual(1_000);
});
