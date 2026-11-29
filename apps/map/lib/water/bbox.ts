// The box grid of the water route's bbox ops (gauges, nwps, wells), in a module
// with no server imports so the browser asks in the same cells the server
// answers in. The edge caches one entry per URL: a browser that sends its raw
// view box gets a new entry on every pan, and every one of those is a function
// call that can become a publisher call. Sending the snapped box makes nearby
// views, and different visitors over the same place, share one entry.

export type Bbox = [number, number, number, number];

export const MAX_SPAN_DEG = 4;

/** Clamp to MAX_SPAN_DEG around the centre and snap outward to a 0.5 degree grid. */
export function snapBbox(v: Bbox): Bbox {
  let [w, s, e, n] = v;
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  w = Math.max(w, cx - MAX_SPAN_DEG / 2);
  e = Math.min(e, cx + MAX_SPAN_DEG / 2);
  s = Math.max(s, cy - MAX_SPAN_DEG / 2);
  n = Math.min(n, cy + MAX_SPAN_DEG / 2);
  // `+ 0` turns a negative zero (ceil of -0.3) into zero, so a box is one value however it was reached.
  const f = (x: number) => Math.floor(x * 2) / 2 + 0;
  const c = (x: number) => Math.ceil(x * 2) / 2 + 0;
  return [f(w), f(s), c(e), c(n)];
}

/**
 * The `bbox=` value a browser sends for a view: the box the server would snap
 * it to, so the URL is the same for every view inside one cell. Snapping is
 * idempotent, so the server's own snap of this value changes nothing.
 */
export function snappedBboxParam(v: Bbox): string {
  return snapBbox(v).join(",");
}
