// The box grid the browser and the water route share. The browser sends the
// snapped box so views a pan apart ask one URL (one edge entry, at most one
// publisher call); these cases hold the three things that depends on.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_SPAN_DEG, snapBbox, snappedBboxParam, type Bbox } from "./bbox";
import { groundwaterLayer } from "@/lib/layers/groundwater";
import { waterLayer } from "@/lib/layers/water";
import type { FetchContext } from "@/lib/layers/types";

/** A seeded generator (mulberry32), so a failure names a box that can be replayed. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomBoxes(n: number, seed: number): Bbox[] {
  const r = seeded(seed);
  const out: Bbox[] = [];
  for (let i = 0; i < n; i++) {
    const w = -170 + r() * 330;
    const s = -80 + r() * 150;
    // Spans from a street to a continent: most under the clamp, some far over it.
    const dx = r() < 0.3 ? r() * 30 : r() * 3;
    const dy = r() < 0.3 ? r() * 30 : r() * 3;
    out.push([w, s, w + dx, s + dy]);
  }
  return out;
}

describe("snapBbox", () => {
  it("is idempotent, so the server's snap of what the browser sent changes nothing", () => {
    for (const b of randomBoxes(5000, 20261129)) {
      const once = snapBbox(b);
      expect(snapBbox(once), `box ${b.join(",")}`).toEqual(once);
      // And through the URL: what the route parses back out of the parameter snaps to itself.
      const parsed = snappedBboxParam(b).split(",").map(Number) as Bbox;
      expect(snapBbox(parsed), `box ${b.join(",")}`).toEqual(once);
    }
  });

  it("lands on the half-degree grid and never spans more than the clamp plus one cell", () => {
    for (const b of randomBoxes(2000, 7)) {
      const [w, s, e, n] = snapBbox(b);
      for (const x of [w, s, e, n]) expect(Number.isInteger(x * 2), `box ${b.join(",")}`).toBe(true);
      expect(e - w).toBeLessThanOrEqual(MAX_SPAN_DEG + 0.5);
      expect(n - s).toBeLessThanOrEqual(MAX_SPAN_DEG + 0.5);
    }
  });

  it("covers the view it was asked for when the view is inside the clamp", () => {
    for (const b of randomBoxes(2000, 11)) {
      if (b[2] - b[0] > MAX_SPAN_DEG || b[3] - b[1] > MAX_SPAN_DEG) continue;
      const [w, s, e, n] = snapBbox(b);
      expect(w <= b[0] && s <= b[1] && e >= b[2] && n >= b[3], `box ${b.join(",")}`).toBe(true);
    }
  });

  it("gives two views a small pan apart the same parameter", () => {
    expect(snappedBboxParam([-98.31, 29.72, -97.19, 30.83])).toBe("-98.5,29.5,-97,31");
    expect(snappedBboxParam([-98.32, 29.73, -97.18, 30.84])).toBe("-98.5,29.5,-97,31");
    // A view over a grid line is another cell.
    expect(snappedBboxParam([-98.52, 29.72, -97.19, 30.83])).toBe("-99,29.5,-97,31");
  });
});

describe("the water layers ask in the server's cells", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Every URL the layer fetched, with each call answered as an empty, well-formed envelope. */
  function recordFetch(): string[] {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(String(url));
      const body = String(url).startsWith("/data/") ? { features: [] } : { data: [], bbox: [-98.5, 29.5, -97, 31], returned: 0 };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    return urls;
  }

  const ctx = (bbox: Bbox): FetchContext => ({
    keys: {},
    view: { lon: (bbox[0] + bbox[2]) / 2, lat: (bbox[1] + bbox[3]) / 2, height: 120_000, heading: 0, pitch: 0, bbox },
    now: Date.parse("2026-11-29T09:00:00Z"),
    options: {},
  });

  it("surface water: gauges and flood points for two nearby views are one URL each", async () => {
    const urls = recordFetch();
    await waterLayer.fetch(ctx([-98.31, 29.72, -97.19, 30.83]));
    await waterLayer.fetch(ctx([-98.32, 29.73, -97.18, 30.84]));
    const api = urls.filter((u) => u.startsWith("/api/water?op=gauges") || u.startsWith("/api/water?op=nwps"));
    expect(api).toEqual([
      "/api/water?op=gauges&bbox=-98.5,29.5,-97,31",
      "/api/water?op=nwps&bbox=-98.5,29.5,-97,31",
      "/api/water?op=gauges&bbox=-98.5,29.5,-97,31",
      "/api/water?op=nwps&bbox=-98.5,29.5,-97,31",
    ]);
  });

  it("surface water: Texas reservoirs are still cut to the view, not to the cell", async () => {
    const reservoir = (id: string, lon: number, lat: number) => ({ id, name: id, lon, lat, percentFull: 50, capacityAcFt: 1, storageAcFt: 1, elevationFt: 1, poolElevationFt: 1, tags: [] });
    vi.stubGlobal("fetch", async (url: string) => {
      const u = String(url);
      const body = u.startsWith("/data/")
        ? { features: [] }
        : u.includes("op=twdb")
          ? { data: [reservoir("in-view", -97.8, 30.3), reservoir("in-cell-only", -98.45, 29.55)] }
          : { data: [], bbox: [-98.5, 29.5, -97, 31], returned: 0 };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    const r = await waterLayer.fetch(ctx([-98.31, 29.72, -97.19, 30.83]));
    const ids = r.collection.features.map((f) => f.properties.id).filter((id) => id.startsWith("twdb:"));
    expect(ids).toEqual(["twdb:in-view"]);
  });

  it("groundwater: wells for two nearby views are one URL", async () => {
    const urls = recordFetch();
    await groundwaterLayer.fetch(ctx([-98.31, 29.72, -97.19, 30.83]));
    await groundwaterLayer.fetch(ctx([-98.32, 29.73, -97.18, 30.84]));
    expect(urls.filter((u) => u.startsWith("/api/water?op=wells"))).toEqual(["/api/water?op=wells&bbox=-98.5,29.5,-97,31", "/api/water?op=wells&bbox=-98.5,29.5,-97,31"]);
  });
});

describe("every browser caller of the snapped ops", () => {
  // The layer cases above drive two call sites; the others (the upstream panel, turbidity)
  // need a catchment or a Sentinel scene to reach. This reads the source instead: any
  // line that builds a gauges, flood-point or wells URL with a box must build it from
  // snappedBboxParam, in a file that imports it.
  // apps/map, from this file (lib/water), so the check does not depend on where vitest was started.
  const APP = fileURLToPath(new URL("../..", import.meta.url));
  const ROOTS = ["lib", "components", "app"];
  const CALL = /\/api\/water\?op=(gauges|nwps|wells)[^`"']*bbox=\$\{/;

  function sources(dir: string, out: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "api") sources(p, out);
      } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
  }

  it("sends the snapped box, never a rounded view box", () => {
    const callers: string[] = [];
    for (const file of ROOTS.flatMap((r) => sources(join(APP, r)))) {
      const text = readFileSync(file, "utf8");
      const all = text.split(/\r?\n/);
      const lines = all.filter((l) => CALL.test(l));
      if (!lines.length) continue;
      callers.push(relative(APP, file).split(sep).join("/"));
      expect(text, file).toContain('import { snappedBboxParam } from "@/lib/water/bbox"');
      // The box handed to the URL is not a rounded one built a line earlier either.
      expect(all.filter((l) => /\bbbox\w*\s*=.*toFixed/.test(l)), file).toEqual([]);
      for (const l of lines) {
        expect(l, file).not.toContain("toFixed");
        expect(/bbox=\$\{(snappedBboxParam\(|bboxParam\}|bbox\})/.test(l), `${file}: ${l.trim()}`).toBe(true);
      }
    }
    // The four known callers; a new one shows up here and has to be looked at.
    expect(callers.sort()).toEqual(["lib/fabric/upstreamStore.ts", "lib/layers/groundwater.ts", "lib/layers/turbidity.ts", "lib/layers/water.ts"]);
  });
});
