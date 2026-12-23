// How long the host's edge may repeat a scene or terrain answer: exactly as long as this server would
// have repeated it, counted from the oldest reading in it, and never longer. Browsers and every other
// cache still get `no-store`. Vercel reads this header itself and does not pass it on.
import type { Provenance } from "@/lib/provenance/types";

export const EDGE_HEADER = "Vercel-CDN-Cache-Control";

/** Seconds of freshness left, or 0: something in it has no reading time, is past its time, or comes from the future. */
export function freshForS(provenance: readonly Provenance[], ttlMs: number, now = Date.now()): number {
  const read = provenance.map((p) => Date.parse(p.retrievedAt));
  if (!read.length || read.some((t) => !Number.isFinite(t) || t > now)) return 0;
  return Math.max(0, Math.floor((Math.min(...read) + ttlMs - now) / 1000));
}

/** Marks a complete, fresh answer. Anything else goes out as before. */
export function keepAtEdge<T extends Response>(response: T, complete: boolean, seconds: number): T {
  if (complete && seconds > 0) response.headers.set(EDGE_HEADER, `max-age=${seconds}`);
  return response;
}
