import { describe, expect, it } from "vitest";
import {
  capabilityReport,
  loadWorldkit,
  missingExports,
  SPLAT_LAYERS,
  WORLDKIT_ABI_VERSION,
  WORLDKIT_REQUIRED_EXPORTS,
  WORLDKIT_SYSTEMS,
  WorldkitUnavailableError,
  wrapExports,
  type WorldkitExports,
} from "./worldkit";

// A hand-assembled 154-byte wasm module exporting the worldkit ABI with
// trivial bodies (abi = 1, noise2 returns x, fbm2 returns -0.5,
// splat_weight returns its layer index, clipmap_level returns 2). It
// exercises the real WebAssembly.instantiate path in loadWorldkit. It
// is a test fixture, not the Rust build: the crate's own wasm output
// is verified natively (cargo build for wasm32) and not committed.
const FIXTURE_WASM = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 25, 4, 96, 0, 1, 127, 96, 3, 125, 125,
  127, 1, 125, 96, 4, 125, 125, 127, 127, 1, 125, 96, 1, 125, 1, 127, 3, 6,
  5, 0, 1, 2, 1, 3, 7, 77, 5, 14, 119, 107, 95, 97, 98, 105, 95, 118, 101,
  114, 115, 105, 111, 110, 0, 0, 9, 119, 107, 95, 110, 111, 105, 115, 101,
  50, 0, 1, 7, 119, 107, 95, 102, 98, 109, 50, 0, 2, 15, 119, 107, 95, 115,
  112, 108, 97, 116, 95, 119, 101, 105, 103, 104, 116, 0, 3, 16, 119, 107,
  95, 99, 108, 105, 112, 109, 97, 112, 95, 108, 101, 118, 101, 108, 0, 4,
  10, 30, 5, 4, 0, 65, 1, 11, 4, 0, 32, 0, 11, 7, 0, 67, 0, 0, 0, 191, 11,
  5, 0, 32, 2, 178, 11, 4, 0, 65, 2, 11,
]);

// A plain-object test double for the ABI, used where the wasm fixture's
// trivial bodies cannot express the behaviour under test.
function fakeExports(overrides: Partial<WorldkitExports> = {}): WorldkitExports {
  return {
    wk_abi_version: () => WORLDKIT_ABI_VERSION,
    wk_noise2: (x) => x,
    wk_fbm2: (_x, _y, _seed, octaves) => octaves,
    wk_splat_weight: (_h, _s, layer) => layer / 10,
    wk_clipmap_level: () => 3,
    ...overrides,
  };
}

describe("worldkit manifest", () => {
  it("lists the ten systems once each, none wired into the site", () => {
    expect(WORLDKIT_SYSTEMS).toHaveLength(10);
    const ids = WORLDKIT_SYSTEMS.map((s) => s.id);
    expect(new Set(ids).size).toBe(10);
    expect(ids).toEqual([
      "scene",
      "physics",
      "particles",
      "terrain",
      "voxel",
      "material",
      "navmesh",
      "pose",
      "mesh",
      "noise",
    ]);
    for (const system of WORLDKIT_SYSTEMS) {
      expect(system.wiredIntoSite).toBe(false);
      expect(system.inspiration.length).toBeGreaterThan(0);
      expect(system.kernel.length).toBeGreaterThan(0);
    }
  });

  it("only noise and terrain claim a wasm boundary today", () => {
    const wasm = WORLDKIT_SYSTEMS.filter((s) => s.exposure === "wasm-scalar");
    expect(wasm.map((s) => s.id).sort()).toEqual(["noise", "terrain"]);
  });

  it("capability report is honest with and without a module", () => {
    const without = capabilityReport(null);
    expect(without.every((c) => !c.reachable)).toBe(true);
    const withApi = capabilityReport(wrapExports(fakeExports()));
    const reachable = withApi.filter((c) => c.reachable).map((c) => c.id);
    expect(reachable.sort()).toEqual(["noise", "terrain"]);
  });
});

describe("wrapExports", () => {
  it("wraps a complete export set and maps splat layers", () => {
    const api = wrapExports(fakeExports());
    expect(api.abiVersion).toBe(WORLDKIT_ABI_VERSION);
    expect(api.noise2(0.25, 9, 1)).toBe(0.25);
    expect(api.splatWeights(10, 0.2)).toEqual({
      sand: 0,
      grass: 0.1,
      rock: 0.2,
      snow: 0.3,
    });
    expect(SPLAT_LAYERS).toEqual(["sand", "grass", "rock", "snow"]);
    expect(api.clipmapLevel(500)).toBe(3);
  });

  it("clamps octaves to the ABI range", () => {
    const api = wrapExports(fakeExports());
    expect(api.fbm2(0, 0, 1, 99)).toBe(8);
    expect(api.fbm2(0, 0, 1, 0)).toBe(1);
    expect(api.fbm2(0, 0, 1, 4)).toBe(4);
  });

  it("refuses missing exports by name, with no JS fallback", () => {
    const partial = { wk_abi_version: () => 1 };
    expect(missingExports(partial)).toEqual([
      "wk_noise2",
      "wk_fbm2",
      "wk_splat_weight",
      "wk_clipmap_level",
    ]);
    expect(missingExports(null)).toEqual([...WORLDKIT_REQUIRED_EXPORTS]);
    expect(() => wrapExports(partial)).toThrow(WorldkitUnavailableError);
    try {
      wrapExports(partial);
    } catch (error) {
      expect((error as WorldkitUnavailableError).missing).toContain("wk_noise2");
    }
  });

  it("refuses an ABI version mismatch", () => {
    expect(() =>
      wrapExports(fakeExports({ wk_abi_version: () => 999 })),
    ).toThrow(/ABI version 999/);
  });

  it("rejects non-finite inputs instead of passing them to wasm", () => {
    const api = wrapExports(fakeExports());
    expect(() => api.noise2(Number.NaN, 0, 1)).toThrow(RangeError);
    expect(() => api.clipmapLevel(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("loadWorldkit", () => {
  it("instantiates a real wasm module and calls through it", async () => {
    const api = await loadWorldkit(FIXTURE_WASM);
    expect(api.abiVersion).toBe(1);
    expect(api.noise2(0.25, 9, 1)).toBe(0.25);
    expect(api.fbm2(0, 0, 1, 4)).toBe(-0.5);
    // Fixture returns the layer index, proving the name-to-index map.
    expect(api.splatWeight(0, 0, "rock")).toBe(2);
    expect(api.clipmapLevel(5)).toBe(2);
  });

  it("accepts a precompiled module too", async () => {
    const compiled = await WebAssembly.compile(FIXTURE_WASM);
    const api = await loadWorldkit(compiled);
    expect(api.abiVersion).toBe(1);
  });

  it("garbage bytes fail as unavailable, not as a crash", async () => {
    await expect(loadWorldkit(new Uint8Array([1, 2, 3]))).rejects.toThrow(
      WorldkitUnavailableError,
    );
  });
});
