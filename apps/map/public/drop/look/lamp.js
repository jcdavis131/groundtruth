// A plain street lamp in the same 28-byte vertex layout as cars and people. Invented street furniture.
export function lampModel() {
  const v = [], idx = [], metal = [92, 96, 98, 30], lens = [230, 220, 200, 110];
  const tube = (a, b, ra, rb, n, col) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d), up = Math.abs(d[2]) / l > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const c = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]], unit = (p) => { const k = Math.hypot(...p); return p.map((t) => t / k); };
    const e = unit(c(d, up)), g = unit(c(e, d)), base = v.length;
    for (let i = 0; i <= n; i++) { const t = (i / n) * 2 * Math.PI, o = [0, 1, 2].map((k) => e[k] * Math.cos(t) + g[k] * Math.sin(t)); v.push({ p: a.map((q, k) => q + o[k] * ra), n: o, col }, { p: b.map((q, k) => q + o[k] * rb), n: o, col }); }
    for (let i = 0; i < n; i++) { const o = base + i * 2; idx.push(o, o + 1, o + 2, o + 2, o + 1, o + 3); }
  };
  const box = (c, s, col, only) => { for (let f = 0; f < 6; f++) {
    if (only !== undefined && f !== only) continue;
    const a = f >> 1, sg = f & 1 ? 1 : -1, u = (a + 1) % 3, w = (a + 2) % 3, base = v.length;
    for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const p = c.slice(), n = [0, 0, 0]; p[a] += sg * s[a]; p[u] += i * s[u]; p[w] += j * s[w]; n[a] = sg; v.push({ p, n, col }); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  } };
  tube([0, 0, 0], [0, 0, 0.5], 0.14, 0.12, 8, metal); tube([0, 0, 0.5], [0, 0, 8.3], 0.085, 0.055, 8, metal);
  tube([0, 0, 8.2], [0, 0.7, 8.55], 0.045, 0.04, 6, metal); tube([0, 0.7, 8.55], [0, 1.7, 8.62], 0.04, 0.04, 6, metal);
  box([0, 1.95, 8.62], [0.13, 0.33, 0.05], metal); box([0, 1.95, 8.562], [0.105, 0.27, 0.006], lens);
  const out = new ArrayBuffer(v.length * 28), f = new Float32Array(out), i8 = new Int8Array(out), u8 = new Uint8Array(out);
  v.forEach(({ p, n, col }, i) => { f.set(p, i * 7); for (let k = 0; k < 3; k++) i8[i * 28 + 12 + k] = Math.round(n[k] * 127); u8.set(col, i * 28 + 16); });
  return { kind: 20, vertices: u8, indices: new Uint32Array(idx) };
}
