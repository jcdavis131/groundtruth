// What the drawing of water, trees, signals and mapped lamps is prepared from, once: wave and leaf pictures, leaf sprays
// grown on the engine's crowns, and per cell the props in drawing order with the shade their crowns cast.
export const WAVES = 256, LEAVES = 512, CROWN = 512, PLOTS = 8;
export const BROAD = 30, NEEDLE = 31, PALM = 32, SIGNAL = 40, LAMP = 41;
export const isTree = (kind) => kind >= BROAD && kind <= PALM;
const TAU = 2 * Math.PI;
export const random = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

/** A tiling sea running along +x: RG slope, B height, A slope squared. The mean of A less the square of the mean slope is
 *  how rough the water inside one far pixel is, so waves too small to see still widen the glitter instead of flickering. */
export function wavePixels() {
  const N = WAVES, sx = new Float32Array(N * N), sy = new Float32Array(N * N), z = new Float32Array(N * N), r = random(7), out = new Uint8Array(N * N * 4);
  for (let w = 0; w < 30; w++) {
    const k = 3 + Math.floor(20 * (w / 30) ** 1.5), turn = (r() + r() - 1) * 1.25, kx = Math.max(1, Math.round(k * Math.cos(turn))), ky = Math.round(k * Math.sin(turn));
    const len = Math.hypot(kx, ky), steep = 1 / Math.sqrt(len + 2), dx = Math.cos(TAU * kx / N), ds = Math.sin(TAU * kx / N), from = r() * TAU;
    for (let j = 0; j < N; j++) {
      let c = Math.cos(from + TAU * ky * j / N), s = Math.sin(from + TAU * ky * j / N);
      for (let i = 0, p = j * N; i < N; i++, p++) { sx[p] += steep * kx / len * c; sy[p] += steep * ky / len * c; z[p] += steep / len * s; const n = c * dx - s * ds; s = s * dx + c * ds; c = n; }
    }
  }
  let all = 0, high = 0; for (let p = 0; p < N * N; p++) { all += sx[p] ** 2 + sy[p] ** 2; high = Math.max(high, Math.abs(z[p])); }
  const k = 0.33 / Math.sqrt(all / (N * N)), put = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);     // slopes stored with a mean size of 0.33
  for (let p = 0; p < N * N; p++) { const a = Math.max(-1, Math.min(1, sx[p] * k)), b = Math.max(-1, Math.min(1, sy[p] * k)); out[p * 4] = put(a * 0.5 + 0.5); out[p * 4 + 1] = put(b * 0.5 + 0.5); out[p * 4 + 2] = put(z[p] / high * 0.5 + 0.5); out[p * 4 + 3] = put(a * a + b * b); }
  return out;
}

/** Sprays of leaves, two pictures one after the other: broad leaves, needles. R light and dark of single leaves, A shape. */
export function leafPixels(N = LEAVES) {
  const k = N / 256, out = new Uint8Array(N * N * 4 * 2), r = random(3);
  const leaf = (layer, x, y, turn, long, wide, tone) => {
    const c = Math.cos(turn), s = Math.sin(turn), reach = Math.ceil(long) + 1;
    for (let j = Math.max(1, Math.floor(y - reach)); j <= Math.min(N - 2, y + reach); j++) for (let i = Math.max(1, Math.floor(x - reach)); i <= Math.min(N - 2, x + reach); i++) {
      const u = ((i - x) * c + (j - y) * s) / long, v = (-(i - x) * s + (j - y) * c) / wide;
      if (Math.abs(u) > 1.15 || Math.abs(v) > 1.2) continue;
      const edge = 1 - Math.abs(u) ** 1.6 - Math.abs(v) / Math.max(0.12, 1 - 0.55 * Math.abs(u + 0.15));
      if (edge <= 0) continue;
      const p = ((layer * N + j) * N + i) * 4, vein = Math.abs(v) < 0.12 ? 0.86 : 1; out[p] = 255 * Math.min(1, tone * vein * (0.88 + 0.12 * v)); out[p + 3] = Math.max(out[p + 3], Math.min(255, edge * wide * 260));
    }
  };
  for (let i = 0; i < 250; i++) { const a = r() * TAU, d = Math.sqrt(r()) * N * 0.40, tone = 0.45 + 0.55 * (i / 250) * (0.7 + 0.3 * r()); leaf(0, N / 2 + Math.cos(a) * d, N / 2 + Math.sin(a) * d, a + (r() - 0.5) * 2.2, (10 + r() * 6) * k, (4.4 + r() * 2.2) * k, tone); }
  for (let twig = 0; twig < 15; twig++) {
    const a = -Math.PI / 2 + (twig / 14 - 0.5) * 2.6, long = N * (0.30 + 0.17 * r()), x0 = N / 2, y0 = N * 0.80;
    for (let i = 0; i < 30; i++) { const t = i / 30, x = x0 + Math.cos(a) * long * t * 1.35, y = y0 + Math.sin(a) * long * t * 1.35 + 18 * k * t * t; for (const side of [-1, 1]) leaf(1, x + Math.cos(a + side) * 3 * k, y + Math.sin(a + side) * 3 * k, a + side * 0.75, 10 * k * (1.1 - 0.5 * t), 1.25 * k, 0.5 + 0.5 * r()); }
  }
  return out;
}

const RATIO = { [BROAD]: 2.3, [NEEDLE]: 3.2 };
/** The engine's tree with leaf sprays added over its crown, so that a plain hull reads as foliage. The hull itself is drawn in and becomes
 *  the dark inside. Same 28-byte layout; sprays have code 31 and carry their picture coordinates where people carry their limbs. */
export function leafy(model, sprays) {
  const f = new Float32Array(model.vertices.slice().buffer), u8 = new Uint8Array(f.buffer), i8 = new Int8Array(f.buffer), ix = model.indices, n = f.length / 7;
  const leaf = (v) => u8[v * 28 + 19] > 25 && u8[v * 28 + 19] < 36, faces = [], ratio = RATIO[model.kind];
  let total = 0, low = Infinity, high = -Infinity;
  for (let v = 0; v < n; v++) if (leaf(v)) { low = Math.min(low, f[v * 7 + 2]); high = Math.max(high, f[v * 7 + 2]); }
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b, c] = [ix[t], ix[t + 1], ix[t + 2]]; if (!leaf(a)) continue;
    const e = [0, 1, 2].map((k) => (f[b * 7 + k] - f[a * 7 + k]) * (k === 2 ? ratio : 1)), g = [0, 1, 2].map((k) => (f[c * 7 + k] - f[a * 7 + k]) * (k === 2 ? ratio : 1));
    const area = Math.hypot(e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]); total += area; faces.push([total, a, b, c]);
  }
  if (!ratio || !faces.length || !sprays) return { kind: model.kind, vertices: u8, indices: ix.slice() };
  const r = random(model.kind), needle = model.kind === NEEDLE, verts = [], idx = [], mid = (low + high) / 2, half = Math.max(1e-3, (high - low) / 2), col = [];
  for (let s = 0; s < sprays; s++) {
    const want = (s + r()) / sprays * total, [, a, b, c] = faces.find((q) => q[0] >= want) ?? faces.at(-1); let u = r(), v = r(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const p = [0, 1, 2].map((k) => f[a * 7 + k] * (1 - u - v) + f[b * 7 + k] * u + f[c * 7 + k] * v); if (needle && p[2] > high - 0.06 * (high - low)) { p[2] -= 0.08 * (high - low); } if (!s) col.push(...u8.subarray(a * 28 + 16, a * 28 + 19));
    const flat = Math.hypot(p[0], p[1]) || 1e-3, up = needle ? 0.35 : (p[2] - mid) / half, o = needle ? [p[0] / flat, p[1] / flat, up] : [p[0], p[1], up * 0.9], l = Math.hypot(...o) || 1; for (let k = 0; k < 3; k++) o[k] /= l;
    // Turned a good way off the hull, so that seen from the side the outline is leaves and not edges of paper.
    const lean = needle ? 0.5 : 1.0, m = o.map((q) => q + (r() - 0.5) * 2 * lean), ml = Math.hypot(...m) || 1; for (let k = 0; k < 3; k++) m[k] /= ml;
    let e1 = [m[1], -m[0], 0]; const el = Math.hypot(...e1); e1 = el > 0.05 ? e1.map((q) => q / el) : [1, 0, 0];
    let e2 = [e1[1] * m[2] - e1[2] * m[1], e1[2] * m[0] - e1[0] * m[2], e1[0] * m[1] - e1[1] * m[0]]; if (e2[2] < 0) { e2 = e2.map((q) => -q); }
    const roll = needle ? Math.PI + (r() - 0.5) * 0.7 : r() * TAU, cr = Math.cos(roll), sr = Math.sin(roll), size = needle ? 0.24 * (1.15 - 0.6 * (p[2] - low) / Math.max(1e-3, high - low)) + 0.04 : 0.20 + 0.10 * r(), base = verts.length;
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const q = [0, 1, 2].map((k) => (e1[k] * (x * cr - y * sr) + e2[k] * (x * sr + y * cr)) * size); verts.push({ p: [p[0] * 0.92 + q[0], p[1] * 0.92 + q[1], p[2] + q[2] / ratio], n: o, uv: [x * 0.5 + 0.5, 0.5 - y * 0.5], tone: 0.82 + 0.18 * r() });
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  for (let v = 0; v < n; v++) if (leaf(v)) { const p = v * 7; f[p] *= 0.86; f[p + 1] *= 0.86; f[p + 2] = mid + (f[p + 2] - mid) * 0.9; }
  const out = new Uint8Array(f.byteLength + verts.length * 28), g = new Float32Array(out.buffer), s8 = new Int8Array(out.buffer); out.set(u8); void i8;
  verts.forEach((q, k) => { const at = n + k; g.set(q.p, at * 7); for (let c = 0; c < 3; c++) { s8[at * 28 + 12 + c] = Math.round(q.n[c] * 127); out[at * 28 + 16 + c] = col[c] * q.tone; } out[at * 28 + 19] = 31; g.set(q.uv, at * 7 + 5); });
  const indices = new Uint32Array(ix.length + idx.length); indices.set(ix); idx.forEach((q, k) => { indices[ix.length + k] = q + n; });
  return { kind: model.kind, vertices: out, indices };
}

/** Where a lamp model's light hangs, seen from its foot: the middle of its lens. */
export function lensOf(model) {
  const f = new Float32Array(model.vertices.buffer, model.vertices.byteOffset, model.vertices.byteLength >> 2), at = [0, 0, 0]; let n = 0;
  for (let v = 0; v < f.length / 7; v++) if (Math.abs(model.vertices[v * 28 + 19] - 105) < 7) { for (let k = 0; k < 3; k++) at[k] += f[v * 7 + k]; n++; }
  return n ? at.map((q) => q / n) : [0, 1.9, 8.4];
}

/** One cell's props in drawing order: trees plot by plot, then signals, then lamps. null when there are none. */
export function sortProps(bytes, box) {
  const count = bytes ? (bytes.byteLength / 32) | 0 : 0; if (!count) return null;
  const from = new Uint32Array(bytes.slice(0, count * 32).buffer), f = new Float32Array(from.buffer), list = [], r = random(count);
  const sx = PLOTS / Math.max(1, box[2] - box[0]), sy = PLOTS / Math.max(1, box[3] - box[1]), plot = (v, o, s) => Math.max(0, Math.min(PLOTS - 1, Math.floor((v - o) * s)));
  for (let i = 0; i < count; i++) {
    const p = i * 8, kind = Math.round(f[p + 5]); let sound = isTree(kind) || kind === SIGNAL || kind === LAMP; for (const k of [0, 1, 2, 3, 4, 7]) sound &&= Number.isFinite(f[p + k]);
    if (sound && f[p + 4] > 0 && f[p + 7] > 0) list.push([kind === SIGNAL ? 1000 : kind === LAMP ? 1001 : plot(f[p + 1], box[1], sy) * PLOTS + plot(f[p], box[0], sx), i, r()]);
  }
  if (!list.length) return null;
  // Within a plot in no order, so that leaving out the last ones thins evenly.
  list.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  const words = new Uint32Array(list.length * 8), out = new Float32Array(words.buffer), plots = [], bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], n = [0, 0, 0];
  list.forEach(([where, i], k) => {
    for (let q = 0; q < 8; q++) words[k * 8 + q] = from[i * 8 + q];
    const [x, y, z, , high] = f.subarray(i * 8), wide = f[i * 8 + 7], kind = Math.round(f[i * 8 + 5]), reach = kind >= SIGNAL ? 8 : wide * 1.2, top = kind >= SIGNAL ? 11 : high * 1.15;
    n[where < 1000 ? 0 : where - 999]++;
    let box1 = bounds; for (let twice = 0; twice < 2; twice++) {
      box1[0] = Math.min(box1[0], x - reach); box1[1] = Math.min(box1[1], y - reach); box1[2] = Math.min(box1[2], z - 0.5); box1[3] = Math.max(box1[3], x + reach); box1[4] = Math.max(box1[4], y + reach); box1[5] = Math.max(box1[5], z + top);
      if (twice) break;
      if (plots.at(-1)?.where !== where) plots.push({ where, first: k, count: 0, box: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] });
      box1 = plots.at(-1).box; plots.at(-1).count++;
    }
  });
  return { bytes: new Uint8Array(words.buffer), f: out, trees: n[0], signals: n[1], lamps: n[2], plots, box: bounds };
}

/** How much crown stands over each 2 m of the cell, row 0 at the north edge as in the cover picture. */
export function crownPixels(props, box) {
  const N = CROWN, out = new Uint8Array(N * N), sx = N / (box[2] - box[0]), sy = N / (box[3] - box[1]);
  for (let t = 0; t < props.trees; t++) {
    const x = (props.f[t * 8] - box[0]) * sx - 0.5, y = (box[3] - props.f[t * 8 + 1]) * sy - 0.5, r = Math.max(1, Math.min(24, props.f[t * 8 + 7] * sx * 1.15));
    for (let j = Math.max(0, Math.ceil(y - r)); j <= Math.min(N - 1, y + r); j++) for (let i = Math.max(0, Math.ceil(x - r)); i <= Math.min(N - 1, x + r); i++) {
      const d = ((i - x) ** 2 + (j - y) ** 2) / (r * r); if (d < 1) { const p = j * N + i; out[p] = Math.min(255, out[p] + 235 * (1 - d) * (1 - out[p] / 300)); }
    }
  }
  return out;
}
