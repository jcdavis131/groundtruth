// Zero-dependency property-based testing harness.
// Seeded RNG (mulberry32), generators, and shrinking to a minimal counterexample.
// CI (CI env set): deterministic seed. Locally: random seed, printed on failure for repro.
// Repro any failure with PBT_SEED=<seed> in the environment.

export type Gen<T> = (rng: () => number) => T;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const int = (min: number, max: number): Gen<number> =>
  (rng) => min + Math.floor(rng() * (max - min + 1));

export const float = (min: number, max: number): Gen<number> =>
  (rng) => min + rng() * (max - min);

/** Floats biased toward edges/extremes, where UI math breaks. */
export const edgeFloat = (min: number, max: number): Gen<number> => (rng) => {
  const r = rng();
  if (r < 0.15) return min;
  if (r < 0.3) return max;
  if (r < 0.4) return min + (max - min) * rng() * 0.001;
  if (r < 0.5) return max - (max - min) * rng() * 0.001;
  return min + rng() * (max - min);
};

export const bool: Gen<boolean> = (rng) => rng() < 0.5;

export const pick = <T,>(...options: T[]): Gen<T> =>
  (rng) => options[Math.floor(rng() * options.length)];

export const arrayOf = <T,>(gen: Gen<T>, minLen: number, maxLen: number): Gen<T[]> =>
  (rng) => Array.from({ length: int(minLen, maxLen)(rng) }, () => gen(rng));

export const record = <T extends Record<string, unknown>>(shape: { [K in keyof T]: Gen<T[K]> }): Gen<T> =>
  (rng) => Object.fromEntries(Object.entries(shape).map(([k, g]) => [k, (g as Gen<unknown>)(rng)])) as T;

/** Candidate simpler values for shrinking: toward 0 / empty / false. */
function shrinkCandidates(value: unknown): unknown[] {
  if (typeof value === "number" && Number.isFinite(value) && value !== 0) {
    const out: number[] = [0];
    let v = value;
    for (let i = 0; i < 40 && Math.abs(v) > 1e-12; i++) { v /= 2; out.push(v); }
    if (Number.isInteger(value) && Math.abs(value) > 1) out.push(Math.sign(value), value - Math.sign(value));
    return out;
  }
  if (typeof value === "boolean" && value) return [false];
  if (typeof value === "string" && value.length) return ["", value.slice(0, Math.floor(value.length / 2))];
  if (Array.isArray(value) && value.length) {
    const out: unknown[] = [[], value.slice(0, Math.floor(value.length / 2))];
    value.forEach((item, i) => shrinkCandidates(item).forEach((c) => {
      const copy = [...value]; copy[i] = c; out.push(copy);
    }));
    return out;
  }
  if (value && typeof value === "object") {
    const out: unknown[] = [];
    for (const [k, v] of Object.entries(value)) {
      for (const c of shrinkCandidates(v)) out.push({ ...value, [k]: c });
    }
    return out;
  }
  return [];
}

export interface PropertyOptions { runs?: number; seed?: number }

function resolveSeed(explicit?: number): number {
  if (explicit !== undefined) return explicit;
  const env = process.env.PBT_SEED;
  if (env) return Number(env) >>> 0;
  return process.env.CI ? 0x5eed : (Math.random() * 0xffffffff) >>> 0;
}

/**
 * Run `property` over `runs` generated cases. On failure, shrink to a minimal
 * counterexample and throw with seed + case index + shrunk value for repro.
 */
export function forAll<T>(gen: Gen<T>, property: (value: T) => boolean, options: PropertyOptions = {}): { runs: number; seed: number } {
  const runs = options.runs ?? 1000;
  const seed = resolveSeed(options.seed);
  const rng = mulberry32(seed);
  const holds = (v: T): boolean => { try { return property(v) === true; } catch { return false; } };
  for (let i = 0; i < runs; i++) {
    const value = gen(rng);
    if (holds(value)) continue;
    // Shrink greedily until no candidate still fails.
    let current: unknown = value;
    let improved = true;
    let steps = 0;
    while (improved && steps < 500) {
      improved = false;
      for (const candidate of shrinkCandidates(current)) {
        steps++;
        if (!holds(candidate as T)) { current = candidate; improved = true; break; }
      }
    }
    throw new Error(
      `Property failed (seed=${seed}, case=${i}, shrinkSteps=${steps})\n` +
      `  original: ${JSON.stringify(value)}\n  shrunk:   ${JSON.stringify(current)}\n` +
      `  repro: PBT_SEED=${seed}`,
    );
  }
  return { runs, seed };
}
