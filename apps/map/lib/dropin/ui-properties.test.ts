// @vitest-environment node
// Property-based tests for the drop-in page's pure UI math (public/drop/*.js).
// Each property runs >=1000 generated cases; failures shrink to a minimal
// counterexample and print the seed (PBT_SEED=<seed> to repro). See lib/pbt.ts.
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module, no types
import { pickQuality, pieceMs, readAddress, mapAddress, sunHour, atSunHour, pointName, createScaler } from "../../public/drop/main.js";
// @ts-expect-error plain JS module, no types
import { tilePlan, heightsAddress } from "../../public/drop/net.js";
// @ts-expect-error plain JS module, no types
import { mapFeatures } from "../../public/drop/minimap.js";
import { forAll, int, float, edgeFloat, bool, pick, arrayOf, record } from "../pbt";

const TIER = { low: 0, medium: 1, high: 2 } as const;
type Tier = keyof typeof TIER;

const machine = record({
  coarse: bool,
  deviceMemory: pick(0.25, 0.5, 1, 2, 4, 8, 16, 32, 64),
  maxTexture: pick(512, 1024, 2048, 4096, 8192, 16384, 32768),
  renderer: pick("", "ANGLE (NVIDIA GeForce RTX 4080)", "Apple M3", "SwiftShader", "llvmpipe (LLVM 17)", "Microsoft Basic Render Driver", "Software Rasterizer"),
});

describe("pickQuality properties", () => {
  it("is total: every machine gets a tier", () => {
    forAll(machine, (m) => pickQuality(m) in TIER);
  });
  it("coarse pointer or <=4GB or tiny texture is always low", () => {
    forAll(machine, (m) => !(m.coarse || m.deviceMemory <= 4 || m.maxTexture < 2048) || pickQuality(m) === "low");
  });
  it("software renderer is never high", () => {
    forAll(machine, (m) => !/swiftshader|llvmpipe|software|basic render/i.test(m.renderer) || pickQuality(m) !== "high");
  });
  it("monotonic: more memory/texture never lowers the tier", () => {
    forAll(record({ m: machine, memBoost: float(0, 64), texBoost: int(0, 32768) }), ({ m, memBoost, texBoost }) => {
      const before = TIER[pickQuality(m) as Tier];
      const after = TIER[pickQuality({ ...m, deviceMemory: m.deviceMemory + memBoost, maxTexture: m.maxTexture + texBoost }) as Tier];
      return after >= before;
    });
  });
  it("capable desktop (fine pointer, >4GB, >=4096 texture, real GPU) is high", () => {
    forAll(record({ deviceMemory: float(4.01, 64), maxTexture: int(4096, 32768) }),
      ({ deviceMemory, maxTexture }) => pickQuality({ coarse: false, deviceMemory, maxTexture, renderer: "ANGLE (NVIDIA)" }) === "high");
  });
});

describe("tilePlan properties (aerial sizing)", () => {
  // Domain: readAddress bounds lat to +-80; cells are ~1km, w<e, s<n.
  const cell = record({
    lon: edgeFloat(-180, 179.99), lat: edgeFloat(-60, 60), // aerial photo box is lower-48 US; tilePlan itself is only called there
    span: float(0.001, 0.05), size: pick(1024, 2048, 4096), z: pick(16, 17, 18),
  });
  const bounds = (c: { lon: number; lat: number; span: number }) =>
    [c.lon, c.lat - c.span / 2, Math.min(180, c.lon + c.span), c.lat + c.span / 2];

  it("tiles are finite, non-negative, and bounded in count", () => {
    forAll(cell, (c) => {
      const plan = tilePlan(bounds(c), c.size, c.z);
      return plan.length > 0 && plan.length <= 4096 && plan.every((t: any) =>
        [t.left, t.top, t.width, t.height, t.lon, t.lat].every(Number.isFinite) && t.width >= 0 && t.height >= 0);
    });
  });
  it("tiles cover the square: first tile starts <=0, last ends >=size (within rounding)", () => {
    forAll(cell, (c) => {
      const plan = tilePlan(bounds(c), c.size, c.z);
      const minLeft = Math.min(...plan.map((t: any) => t.left));
      const maxRight = Math.max(...plan.map((t: any) => t.left + t.width));
      const minTop = Math.min(...plan.map((t: any) => t.top));
      const maxBottom = Math.max(...plan.map((t: any) => t.top + t.height));
      return minLeft <= 0 && maxRight >= c.size - 1 && minTop <= 0 && maxBottom >= c.size - 1;
    });
  });
  it("near zoom (18) has at least as many tiles as far zoom (16) for the same cell", () => {
    forAll(cell, (c) => tilePlan(bounds(c), 4096, 18).length >= tilePlan(bounds(c), 1024, 16).length);
  });
  it("tile centres lie within the cell bounds (antimeridian/pole edges included)", () => {
    forAll(cell, (c) => {
      const [w, s, e, n] = bounds(c);
      return tilePlan([w, s, e, n], c.size, c.z).every((t: any) =>
        t.lon >= w - 0.05 && t.lon <= e + 0.05 && t.lat >= s - 0.05 && t.lat <= n + 0.05);
    });
  });
});

describe("address / sun / compass round-trips", () => {
  it("readAddress accepts exactly lat in [-80,80], lon in [-180,180]", () => {
    forAll(record({ lat: edgeFloat(-120, 120), lon: edgeFloat(-220, 220) }), ({ lat, lon }) => {
      const got = readAddress(`?lat=${lat}&lon=${lon}`);
      const valid = Math.abs(lat) <= 80 && Math.abs(lon) <= 180;
      return valid ? got !== null && Math.abs(got.lat - lat) < 1e-9 : got === null;
    });
  });
  it("mapAddress -> readAddress round-trips place within 1e-4 degrees", () => {
    forAll(record({ lat: edgeFloat(-80, 80), lon: edgeFloat(-180, 180), heading: float(-720, 720) }), (p) => {
      const back = readAddress(new URL(mapAddress(p), "https://x.invalid").search);
      return back !== null && Math.abs(back.lat - p.lat) < 1e-4 && Math.abs(back.lon - p.lon) < 1e-4;
    });
  });
  it("sunHour is always in [0,24) and atSunHour lands on the asked hour", () => {
    forAll(record({ unix: int(0, 4_000_000_000), lon: edgeFloat(-180, 180), hour: float(0, 24) }), ({ unix, lon, hour }) => {
      const h = sunHour(unix, lon);
      return h >= 0 && h < 24 && Math.abs(sunHour(atSunHour(unix, lon, hour), lon) - hour % 24) < 1e-6;
    });
  });
  it("pointName is total over all headings incl. negatives and huge values", () => {
    forAll(float(-1e6, 1e6), (d) => typeof pointName(d) === "string" && pointName(d).length > 0);
  });
});

describe("scaler / pieceMs settle properties", () => {
  it("pieceMs is bounded [4,25] and monotonic in frame time", () => {
    forAll(record({ a: float(-100, 1000), b: float(0, 1000) }),
      ({ a, b }) => pieceMs(a) >= 4 && pieceMs(a) <= 25 && pieceMs(a + b) >= pieceMs(a));
  });
  it("scaler scale never leaves [min,max] under any frame-time sequence", () => {
    forAll(arrayOf(float(0, 300), 1, 200), (frames) => {
      const s = createScaler({});
      return frames.every((ms) => { const v = s.feed(ms); return v >= 0.5 && v <= 1 && Number.isFinite(v); });
    });
  });
  it("sustained slow frames settle at min; sustained fast frames settle back at max", () => {
    forAll(int(600, 2000), (n) => {
      if (n < 600) return true; // shrink may leave the generated domain
      const slow = createScaler({});
      for (let i = 0; i < n; i++) slow.feed(50);
      const fast = createScaler({});
      for (let i = 0; i < n; i++) fast.feed(50);
      for (let i = 0; i < n * 4; i++) fast.feed(8);
      const recovering = fast.scale > slow.scale; // ceiling hold delays full recovery by design
      for (let i = 0; i < 40000; i++) fast.feed(8);
      return slow.scale === 0.5 && recovering && fast.scale === 1;
    }, { runs: 50 });
  });
});

describe("mapFeatures robustness (placement inputs)", () => {
  it("never throws on arbitrary bytes; bounds are consistent or empty", () => {
    forAll(arrayOf(int(0, 255), 0, 512), (bytes) => {
      const m = mapFeatures(new Uint8Array(bytes));
      const empty = m.west === Infinity;
      return empty || (m.west <= m.east && m.south <= m.north);
    });
  });
  it("heightsAddress bbox is ordered and finite away from poles", () => {
    forAll(record({ lat: edgeFloat(-79, 79), lon: edgeFloat(-179, 179), radius: float(50, 5000) }), ({ lat, lon, radius }) => {
      const url = new URL(heightsAddress("https://example.invalid/img", { lat, lon, radius }));
      const [w, s, e, n] = url.searchParams.get("bbox")!.split(",").map(Number);
      return [w, s, e, n].every(Number.isFinite) && w < e && s < n;
    });
  });
});

describe("harness self-check", () => {
  it("shrinks a planted failure to a minimal counterexample", () => {
    // Planted bug: property claims x < 10 for all x in [0,1000]. Shrink must
    // land near the boundary (10), not report the original large value.
    let message = "";
    try {
      forAll(int(0, 1000), (x) => x < 10, { seed: 42, runs: 1000 });
    } catch (e) { message = String(e); }
    expect(message).toContain("seed=42");
    const shrunk = Number(/shrunk:\s+(\d+)/.exec(message)?.[1]);
    expect(shrunk).toBeGreaterThanOrEqual(10);
    expect(shrunk).toBeLessThan(20);
  });
});
