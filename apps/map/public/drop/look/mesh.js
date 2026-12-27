// Work done once when a cell arrives: tell street crossings from driveways, place lamps, map roof heights, and cut
// the triangles into tiles so that only what is in view is drawn. Each is done in steps of about a millisecond on a computer.
const LAMP_EVERY = 32, PLAIN = 100;               // metres; dm from an end that is no crossing
const SOME = 30_000;                              // indices looked at in one step
export const TILES = 8, GRID = 2, TOWN = 64;      // tiles a side; metres per roof-map square; squares a side of a block's share of roofs

/** Goes through all steps at once and gives what they lead to. */
export const whole = (steps) => { for (;;) { const { done, value } = steps.next(); if (done) return value; } };

/** Road vertices carry dm to the edge of the nearest end in data[3], 0 inside a crossing. Ends where fewer than three
 *  streets meet (driveways, dead ends) get no crosswalk: their distances are raised to PLAIN. Also makes uv.y positive on
 *  the right of the direction of uv.x. Returns lamps [x, y, z, heading], one every 32 m on alternating sides. */
export function* streets(f, u16, i8, step, indices, blocked) {
  const flip = new Uint8Array((f.length / step) | 0), ends = new Map(), roads = [], lamps = [], bins = new Map();
  const kind = (v) => i8[(v * step + 5) * 4 + 3], data = (v, k) => u16[(v * step + 6) * 2 + k];
  for (let t = 0; t < indices.length; t += 3) {
    if (t % SOME === 0) yield;
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    if (kind(a) !== 1) continue;
    const pa = a * step, pb = b * step, pc = c * step, s1 = f[pb + 3] - f[pa + 3], t1 = f[pb + 4] - f[pa + 4], s2 = f[pc + 3] - f[pa + 3], t2 = f[pc + 4] - f[pa + 4], det = s1 * t2 - s2 * t1;
    if (Math.abs(det) < 1e-4) continue;
    const x1 = f[pb] - f[pa], y1 = f[pb + 1] - f[pa + 1], x2 = f[pc] - f[pa], y2 = f[pc + 1] - f[pa + 1];
    let dx = (t2 * x1 - t1 * x2) / det, dy = (t2 * y1 - t1 * y2) / det; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const right = dy * (s1 * x2 - s2 * x1) / det - dx * (s1 * y2 - s2 * y1) / det > 0;
    if (!right) flip[a] = flip[b] = flip[c] = 1;
    const cls = data(a, 0); if (cls < 1 || cls > 3) continue;
    const e0 = data(a, 3), e1 = data(b, 3), e2 = data(c, 3), hw = data(a, 1) / 100;
    if (!e0 && !e1 && !e2) continue;              // inside a crossing
    roads.push(a, b, c);
    const grow = Math.sign((t2 * (e1 - e0) - t1 * (e2 - e0)) / det);   // does the distance grow along uv.x?
    for (const v of [a, b, c]) if (data(v, 3) === 0) {
      const p = v * step, off = right ? f[p + 4] : -f[p + 4], x = f[p] - dy * off, y = f[p + 1] + dx * off;   // on the centre line
      const key = `${Math.round(x * 2)},${Math.round(y * 2)},${Math.round(Math.atan2(dy * grow, dx * grow) * 4)}`;
      if (!ends.has(key)) ends.set(key, { x, y, dx: dx * grow, dy: dy * grow, hw, real: false });
    }
    for (const [v, w] of [[a, b], [b, c], [c, a]]) {   // lamps stand along the outer edges
      const p = v * step, q = w * step, side = f[p + 4] * (right ? 1 : -1);
      if (Math.abs(Math.abs(f[p + 4]) - hw) > 0.05 || Math.abs(f[p + 4] - f[q + 4]) > 0.05) continue;
      const lo = f[p + 3] < f[q + 3] ? p : q, hi = lo === p ? q : p, s0 = f[lo + 3], span = f[hi + 3] - s0;
      for (let k = Math.ceil((s0 - 16) / LAMP_EVERY); k * LAMP_EVERY + 16 < s0 + span; k++) {
        if ((k & 1 ? 1 : -1) * side < 0) continue;
        const u = (k * LAMP_EVERY + 16 - s0) / span, out = Math.sign(side), e = u16[(lo + 6) * 2 + 3] * (1 - u) + u16[(hi + 6) * 2 + 3] * u;
        const x = f[lo] + (f[hi] - f[lo]) * u + dy * out * 0.55, y = f[lo + 1] + (f[hi + 1] - f[lo + 1]) * u - dx * out * 0.55;
        if (e > 25 && !blocked(x, y)) lamps.push(x, y, f[lo + 2] + (f[hi + 2] - f[lo + 2]) * u + 0.1, Math.atan2(-dy * out, dx * out));
      }
    }
  }
  const SIDE = 24, bin = (x, y) => `${Math.floor(x / SIDE)},${Math.floor(y / SIDE)}`, around = (x, y, visit) => {
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) for (const e of bins.get(bin(x + i * SIDE, y + j * SIDE)) ?? []) visit(e);
  };
  for (const e of ends.values()) { const k = bin(e.x, e.y); if (!bins.has(k)) bins.set(k, []); bins.get(k).push(e); }
  yield;
  let turn = 0;
  for (const e of ends.values()) {
    if (++turn % 400 === 0) yield;
    const arms = [];
    around(e.x, e.y, (o) => {
      // Only ends that look away from a shared middle belong to the same crossing.
      if (Math.hypot(o.x - e.x, o.y - e.y) < e.hw + o.hw + 7 && (o === e || (o.x - e.x) * e.dx + (o.y - e.y) * e.dy < 1) && !arms.some((k) => k.dx * o.dx + k.dy * o.dy > 0.82)) arms.push(o);
    });
    e.real = arms.length > 2;
  }
  const seen = new Uint8Array(flip.length);
  for (const v of roads) {
    if (++turn % 8000 === 0) yield;
    if (seen[v]) continue; seen[v] = 1;
    if (data(v, 3) >= PLAIN) continue;
    const p = v * step; let best = 1e9, real = true;
    around(f[p], f[p + 1], (e) => { const x = f[p] - e.x, y = f[p + 1] - e.y, along = x * e.dx + y * e.dy, d = Math.abs(along - data(v, 3) / 10) + Math.max(0, Math.abs(x * e.dy - y * e.dx) - e.hw); if (d < best) { best = d; real = e.real; } });
    if (!real) u16[(p + 6) * 2 + 3] = PLAIN;
  }
  yield;
  for (let v = 0; v < flip.length; v++) if (flip[v]) f[v * step + 4] = -f[v * step + 4];
  return new Float32Array(lamps);
}

/** Roof height above ground in dm on a 2 m grid aligned to the world. */
export function* roofs(f, u16, i8, step, indices) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const kind = (v) => i8[(v * step + 5) * 4 + 3];
  for (let t = 0; t < indices.length; t++) if (kind(indices[t]) === 4) {
    const p = indices[t] * step; x0 = Math.min(x0, f[p]); x1 = Math.max(x1, f[p]); y0 = Math.min(y0, f[p + 1]); y1 = Math.max(y1, f[p + 1]);
  }
  yield;
  if (!(x1 > x0)) return { x: 0, y: 0, w: 0, h: 0, z: new Uint16Array(0) };
  const gx = Math.floor(x0 / GRID), gy = Math.floor(y0 / GRID), w = Math.min(2048, Math.ceil(x1 / GRID) - gx), h = Math.min(2048, Math.ceil(y1 / GRID) - gy);
  const z = new Uint16Array(w * h);
  for (let t = 0; t < indices.length; t += 3) {
    if (t % SOME === 0) yield;
    if (kind(indices[t]) !== 4) continue;
    const a = indices[t] * step, b = indices[t + 1] * step, c = indices[t + 2] * step, top = u16[(a + 6) * 2 + 1];
    const ax = f[a] / GRID - gx, ay = f[a + 1] / GRID - gy, bx = f[b] / GRID - gx, by = f[b + 1] / GRID - gy, cx = f[c] / GRID - gx, cy = f[c + 1] / GRID - gy;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), s = area < 0 ? -1 : 1;
    if (Math.abs(area) < 1e-9) continue;
    const i1 = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx))), j1 = Math.min(h - 1, Math.floor(Math.max(ay, by, cy)));
    for (let j = Math.max(0, Math.floor(Math.min(ay, by, cy))); j <= j1; j++) for (let i = Math.max(0, Math.floor(Math.min(ax, bx, cx))); i <= i1; i++) {
      const x = i + 0.5, y = j + 0.5;
      if (((bx - ax) * (y - ay) - (by - ay) * (x - ax)) * s < 0 || ((cx - bx) * (y - by) - (cy - by) * (x - bx)) * s < 0 || ((ax - cx) * (y - cy) - (ay - cy) * (x - cx)) * s < 0) continue;
      if (z[j * w + i] < top) z[j * w + i] = top;
    }
  }
  return { x: gx, y: gy, w, h, z };
}

/** How much of the ground some 150 m around lies under roofs, 255 for all of it: TOWN squares a side over the block, row 0 at the
    north edge. Only the block's own roofs and ground count, so the share does not fall off at its border. Null without a roof. */
export function* roofed(roof, box) {
  const N = TOWN, sx = N / (box[2] - box[0]), sy = N / (box[3] - box[1]), one = GRID * GRID * sx * sy; let a = new Float32Array(N * N), any = false;
  if (!(sx > 0 && sy > 0 && one < Infinity)) return null;
  for (let j = 0; j < roof.h; j++) {
    if (j % 128 === 127) yield;
    const y = Math.floor((box[3] - (roof.y + j + 0.5) * GRID) * sy); if (y < 0 || y >= N) continue;
    for (let i = 0; i < roof.w; i++) if (roof.z[j * roof.w + i]) { const x = Math.floor(((roof.x + i + 0.5) * GRID - box[0]) * sx); if (x >= 0 && x < N) { a[y * N + x] += one; any = true; } }
  }
  if (!any) return null;
  yield;
  for (const [m, s] of [[80, sx], [80, sy], [64, sx], [64, sy]]) {   // the mean over so many metres of a row to either side, turned on its side: twice gives both ways
    const r = Math.min(N, Math.max(1, Math.round(m * s)));
    const b = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const i0 = Math.max(0, i - r), i1 = Math.min(N - 1, i + r); let sum = 0; for (let k = i0; k <= i1; k++) sum += a[j * N + k]; b[i * N + j] = sum / (i1 - i0 + 1); }
    a = b;
  }
  return Uint8Array.from(a, (v) => Math.min(255, Math.round(v * 255)));
}

/** Reorders triangles into flat things then casters, each by tile. `tiles` holds per tile: first index, count, box. */
export function* tile(f, i8, step, indices) {
  const n = indices.length / 3, bins = TILES * TILES * 2, bin = new Uint8Array(n), counts = new Uint32Array(bins + 1);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let p = 0; p < f.length; p += step) { if (f[p] < x0) x0 = f[p]; if (f[p] > x1) x1 = f[p]; if (f[p + 1] < y0) y0 = f[p + 1]; if (f[p + 1] > y1) y1 = f[p + 1]; }
  yield;
  const sx = TILES / Math.max(1e-3, x1 - x0), sy = TILES / Math.max(1e-3, y1 - y0);
  for (let t = 0; t < n; t++) {
    const v = indices[t * 3], p = v * step, k = i8[(p + 5) * 4 + 3];
    const b = Math.min(TILES - 1, ((f[p] - x0) * sx) | 0) + TILES * Math.min(TILES - 1, ((f[p + 1] - y0) * sy) | 0) + (k === 3 || k === 4 ? TILES * TILES : 0);
    bin[t] = b; counts[b + 1]++;
  }
  yield;
  for (let b = 0; b < bins; b++) counts[b + 1] += counts[b];
  const start = counts.slice(0, bins), out = new Uint32Array(indices.length), box = new Float32Array(bins * 6), next = start.slice();
  for (let b = 0; b < bins; b++) for (let k = 0; k < 3; k++) { box[b * 6 + k] = Infinity; box[b * 6 + 3 + k] = -Infinity; }
  for (let t = 0; t < n; t++) {
    if (t % (SOME / 3) === 0) yield;
    const b = bin[t], o = next[b]++ * 3;
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k], p = v * step; out[o + k] = v;
      for (let c = 0; c < 3; c++) { const q = f[p + c]; if (q < box[b * 6 + c]) box[b * 6 + c] = q; if (q > box[b * 6 + 3 + c]) box[b * 6 + 3 + c] = q; }
    }
  }
  const tiles = [];
  for (let b = 0; b < bins; b++) if (counts[b + 1] > start[b]) tiles.push({ first: start[b] * 3, count: (counts[b + 1] - start[b]) * 3, box: box.subarray(b * 6, b * 6 + 6), caster: b >= TILES * TILES });
  return { indices: out, tiles };
}
