// TypeScript bridge for the worldkit Rust crate (crates/worldkit).
//
// Honest state, up front: the crate builds natively and for
// wasm32-unknown-unknown with a scalar-only C ABI, and that ABI is
// what this file mirrors. No .wasm binary is committed, no page or
// route imports this module, and nothing here fetches anything: a
// caller that one day builds and hosts the module passes its bytes
// (or a compiled WebAssembly.Module) to loadWorldkit. Until then this
// is types, a manifest, and a validating loader — not a live feature.
//
// Buffer-shaped kernels (scene, physics, particles, voxel, material,
// navmesh, pose, mesh) are native-only today. Exposing them needs a
// shared-memory contract designed with a real consumer; inventing one
// here would be a fake boundary. The manifest below says which is
// which, per system.

export const WORLDKIT_ABI_VERSION = 1;

export type WorldkitSystemId =
  | "scene"
  | "physics"
  | "particles"
  | "terrain"
  | "voxel"
  | "material"
  | "navmesh"
  | "pose"
  | "mesh"
  | "noise";

/** How a kernel can be reached today. Nothing is wired into the site. */
export type WorldkitExposure = "wasm-scalar" | "native-only";

export interface WorldkitSystem {
  id: WorldkitSystemId;
  /** Reference system whose concepts inspired the kernel. */
  inspiration: string;
  /** What the Rust kernel actually implements. */
  kernel: string;
  exposure: WorldkitExposure;
  wiredIntoSite: false;
}

export const WORLDKIT_SYSTEMS: readonly WorldkitSystem[] = [
  {
    id: "scene",
    inspiration: "Godot scene tree and signals",
    kernel: "Generational node arena, paths, groups, immediate and deferred signals",
    exposure: "native-only",
    wiredIntoSite: false,
  },
  {
    id: "physics",
    inspiration: "Jolt rigid-body step",
    kernel: "Fixed-step sphere bodies, spatial-hash broadphase, impulse contacts, sleep",
    exposure: "native-only",
    wiredIntoSite: false,
  },
  {
    id: "particles",
    inspiration: "Effekseer particle emitters",
    kernel: "Fixed-capacity SoA pool, cone emission, size and alpha life curves",
    exposure: "native-only",
    wiredIntoSite: false,
  },
  {
    id: "terrain",
    inspiration: "Terrain3D clipmap and splat painting",
    kernel: "Heightfield sampling, snapped clipmap rings, height/slope splat weights",
    exposure: "wasm-scalar",
    wiredIntoSite: false,
  },
  {
    id: "voxel",
    inspiration: "Voxel greedy meshing",
    kernel: "Exposed-face masks merged into maximal same-material quads",
    exposure: "native-only",
    wiredIntoSite: false,
  },
  {
    id: "material",
    inspiration: "Material Maker PBR node graph",
    kernel: "DAG evaluation to albedo/roughness/metallic/normal, cycle-checked",
    exposure: "native-only",
    wiredIntoSite: false,
  },
  {
    id: "navmesh",
    inspiration: "Recast/Detour navigation",
    kernel: "Walkability from slope/step/erosion, A* with corner-cut guard, smoothing",
    exposure: "native-only",
    wiredIntoSite: false,
  },
  {
    id: "pose",
    inspiration: "ozz-animation pose blending",
    kernel: "Joint hierarchy, slerp crossfade, weighted blend, forward kinematics",
    exposure: "native-only",
    wiredIntoSite: false,
  },
  {
    id: "mesh",
    inspiration: "meshoptimizer",
    kernel: "Vertex-cache reorder with ACMR, position quantization, cluster LOD",
    exposure: "native-only",
    wiredIntoSite: false,
  },
  {
    id: "noise",
    inspiration: "FastNoiseLite",
    kernel: "Value/gradient/cellular noise, fBm, ridged, domain warp",
    exposure: "wasm-scalar",
    wiredIntoSite: false,
  },
] as const;

/** Splat layer order shared with the Rust SplatRules weights array. */
export const SPLAT_LAYERS = ["sand", "grass", "rock", "snow"] as const;
export type SplatLayer = (typeof SPLAT_LAYERS)[number];

/** The exact scalar exports of crates/worldkit/src/wasm.rs. */
export interface WorldkitExports {
  wk_abi_version: () => number;
  wk_noise2: (x: number, y: number, seed: number) => number;
  wk_fbm2: (x: number, y: number, seed: number, octaves: number) => number;
  wk_splat_weight: (height: number, slope: number, layer: number) => number;
  wk_clipmap_level: (distance: number) => number;
}

export const WORLDKIT_REQUIRED_EXPORTS = [
  "wk_abi_version",
  "wk_noise2",
  "wk_fbm2",
  "wk_splat_weight",
  "wk_clipmap_level",
] as const;

export class WorldkitUnavailableError extends Error {
  readonly missing: readonly string[];
  constructor(message: string, missing: readonly string[] = []) {
    super(message);
    this.name = "WorldkitUnavailableError";
    this.missing = missing;
  }
}

/** Names of required exports absent (or not functions) on `candidate`. */
export function missingExports(candidate: unknown): string[] {
  if (typeof candidate !== "object" || candidate === null) {
    return [...WORLDKIT_REQUIRED_EXPORTS];
  }
  const record = candidate as Record<string, unknown>;
  return WORLDKIT_REQUIRED_EXPORTS.filter(
    (name) => typeof record[name] !== "function",
  );
}

export interface WorldkitApi {
  readonly abiVersion: number;
  /** Gradient noise in [-1, 1]. */
  noise2(x: number, y: number, seed: number): number;
  /** fBm noise in [-1, 1]; octaves clamp to 1..8 at the boundary. */
  fbm2(x: number, y: number, seed: number, octaves: number): number;
  /** One splat weight under the default rules; layers sum to 1. */
  splatWeight(height: number, slope: number, layer: SplatLayer): number;
  /** All four splat weights, in SPLAT_LAYERS order. */
  splatWeights(height: number, slope: number): Record<SplatLayer, number>;
  /** Clipmap ring level for a viewer distance (default clipmap). */
  clipmapLevel(distance: number): number;
}

function requireFinite(name: string, value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`worldkit: ${name} must be finite, got ${value}`);
  }
  return value;
}

/**
 * Wrap raw module exports in the typed API, refusing modules that are
 * missing exports or report a different ABI version. Missing stays
 * missing: this throws instead of substituting a JS fallback that
 * would silently disagree with the Rust kernels.
 */
export function wrapExports(candidate: unknown): WorldkitApi {
  const missing = missingExports(candidate);
  if (missing.length > 0) {
    throw new WorldkitUnavailableError(
      `worldkit module is missing exports: ${missing.join(", ")}`,
      missing,
    );
  }
  const exports = candidate as WorldkitExports;
  const abiVersion = exports.wk_abi_version();
  if (abiVersion !== WORLDKIT_ABI_VERSION) {
    throw new WorldkitUnavailableError(
      `worldkit ABI version ${abiVersion}, bridge expects ${WORLDKIT_ABI_VERSION}`,
    );
  }
  const api: WorldkitApi = {
    abiVersion,
    noise2: (x, y, seed) =>
      exports.wk_noise2(
        requireFinite("x", x),
        requireFinite("y", y),
        seed >>> 0,
      ),
    fbm2: (x, y, seed, octaves) =>
      exports.wk_fbm2(
        requireFinite("x", x),
        requireFinite("y", y),
        seed >>> 0,
        Math.min(8, Math.max(1, Math.trunc(octaves) || 1)),
      ),
    splatWeight: (height, slope, layer) => {
      const index = SPLAT_LAYERS.indexOf(layer);
      if (index < 0) {
        throw new RangeError(`worldkit: unknown splat layer ${String(layer)}`);
      }
      return exports.wk_splat_weight(
        requireFinite("height", height),
        requireFinite("slope", slope),
        index,
      );
    },
    splatWeights: (height, slope) => ({
      sand: api.splatWeight(height, slope, "sand"),
      grass: api.splatWeight(height, slope, "grass"),
      rock: api.splatWeight(height, slope, "rock"),
      snow: api.splatWeight(height, slope, "snow"),
    }),
    clipmapLevel: (distance) =>
      exports.wk_clipmap_level(requireFinite("distance", distance)),
  };
  return api;
}

/**
 * Instantiate a worldkit module from bytes or a compiled module the
 * caller obtained. This file deliberately has no URL and no fetch:
 * hosting the .wasm is a deployment decision that has not been made.
 */
export async function loadWorldkit(
  source: BufferSource | WebAssembly.Module,
): Promise<WorldkitApi> {
  let instance: WebAssembly.Instance;
  try {
    const result =
      source instanceof WebAssembly.Module
        ? await WebAssembly.instantiate(source, {})
        : await WebAssembly.instantiate(source, {});
    instance = "instance" in result ? result.instance : result;
  } catch (cause) {
    throw new WorldkitUnavailableError(
      `worldkit module failed to instantiate: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
  }
  return wrapExports(instance.exports);
}

/** Per-system reachability given whether a module was loaded. */
export function capabilityReport(
  api: WorldkitApi | null,
): Array<{ id: WorldkitSystemId; reachable: boolean; via: string }> {
  return WORLDKIT_SYSTEMS.map((system) => {
    if (system.exposure === "wasm-scalar") {
      // Terrain crosses only as splat weights and clipmap level; the
      // heightfield itself stays native until a buffer contract exists.
      const scope =
        system.id === "terrain"
          ? "wasm scalar ABI (splat and clipmap only)"
          : "wasm scalar ABI";
      return {
        id: system.id,
        reachable: api !== null,
        via: api !== null ? scope : "wasm module not loaded",
      };
    }
    return {
      id: system.id,
      reachable: false,
      via: "native Rust only; no JS boundary yet",
    };
  });
}
