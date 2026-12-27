// Draws a made-up street with web/look.js in headless Chrome and checks it. PNGs go to out/look/.
//   node tools/look-test.mjs [shot names...] [--checks] [--small] [--odd] [--nature] [--out=folder]
// park-*, bank-*, trees-*, bird-*, bare-* show the made-up riverside of tools/nature.mjs; --nature checks water, trees and signals on it.
// Shots named real-* need a dumped city cell and models in out/look/real (cell.v, cell.i, m<kind>.v, m<kind>.i, meta.json).
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { launch } from "./browser.mjs";
import { serve } from "./serve.mjs";
import { streets, roofs, tile, whole } from "../../map/public/drop/look/mesh.js";
import { createSky } from "../../map/public/drop/look/sky.js";
import { NATURE, riverside, natureModels, crowded } from "./nature.mjs";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."), out = process.argv.find((a) => a.startsWith("--out="))?.slice(6) ?? join(root, "out/look"), STEP = 9;

// ---- a street, in the frozen vertex layout ----
class Mesh {
  v = []; i = [];
  vertex(p, uv, n, kind, data) { this.v.push({ p, uv, n, kind, data }); return this.v.length - 1; }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  bytes() {
    const buf = new ArrayBuffer(this.v.length * 36), f = new Float32Array(buf), i8 = new Int8Array(buf), u16 = new Uint16Array(buf);
    this.v.forEach((q, k) => { f.set(q.p, k * 9); f.set(q.uv, k * 9 + 3); for (let c = 0; c < 3; c++) i8[k * 36 + 20 + c] = Math.round(q.n[c] * 127); i8[k * 36 + 23] = q.kind; u16.set(q.data, k * 18 + 12); });
    return { vertices: new Uint8Array(buf), indices: new Uint32Array(this.i) };
  }
}
const rand = (s) => { let a = s >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
function building(m, x0, y0, x1, y1, H, seed) {
  const ring = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], dm = Math.round(H * 10); let s = 0;
  const wall = (z0, z1, inset, mark) => { s = 0; ring.forEach((a, k) => {
    const b = ring[(k + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = [(b[1] - a[1]) / L, -(b[0] - a[0]) / L, 0], d = [seed, dm, mark ? 0 : Math.round(L * 10), Math.round(s * 10)];
    const w = (p, u, z) => m.vertex([p[0], p[1], z], [u, z], n, 3, d);
    m.quad(w(a, s, z0), w(b, s + L, z0), w(b, s + L, z1), w(a, s, z1)); s += L;
  }); };
  wall(-1, H, 0, false); if (H > 9) wall(H, H + 0.6, 0, true);
  const r = ring.map((p) => m.vertex([p[0], p[1], H], p, [0, 0, 1], 4, [seed, dm, 0, 0])); m.quad(...r);
}
// Like uni-city: data[3] is the distance to the nearest crossing's edge, 0 inside. Gaps: [where, half width].
function road(m, a, b, hw, cls, oneway, gaps, mirrored = false) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]), d = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], r = [d[1], -d[0]], cuts = new Set([0, L]);
  const edges = gaps.flatMap(([at, w]) => [at - w, at + w]).filter((s) => s > 0 && s < L).sort((p, q) => p - q), dist = (s) => Math.min(600, ...edges.map((e) => Math.abs(e - s)));
  edges.forEach((e) => cuts.add(e)); edges.forEach((e, k) => { if (k + 1 < edges.length) cuts.add((e + edges[k + 1]) / 2); }); for (let s = 8; s < L; s += 8) cuts.add(s);
  const list = [...cuts].sort((p, q) => p - q), at = (s, t, z) => [a[0] + d[0] * s + r[0] * t, a[1] + d[1] * s + r[1] * t, z], v = mirrored ? -1 : 1;
  for (let k = 0; k + 1 < list.length; k++) {
    const mid = (list[k] + list[k + 1]) / 2, inside = gaps.some(([g, w]) => Math.abs(mid - g) < w), row = (s) => [-1, 1].map((t) => m.vertex(at(s, t * hw, 0.06), [s, t * hw * v], [0, 0, 1], 1, [cls, Math.round(hw * 100), oneway + 1, inside ? 0 : Math.round(dist(s) * 10)]));
    const p = row(list[k]), q = row(list[k + 1]); m.quad(p[1], q[1], q[0], p[0]);
  }
  if (cls < 1 || cls > 3) return;
  for (const side of [-1, 1]) for (let k = 0; k + 1 < list.length; k++) {
    let s0 = list[k], s1 = list[k + 1];
    for (const [g, w] of gaps) { if (s0 >= g - w && s1 <= g + w) s1 = s0; else if (s0 < g + w && s1 > g + w) s0 = g + w; else if (s0 < g - w && s1 > g - w) s1 = g - w; }
    if (s1 - s0 < 0.05) continue;
    const t0 = side * hw, t1 = side * (hw + 2.2), data = [cls, Math.round(hw * 100), oneway + 1, 0], v = (s, t, z, n) => m.vertex(at(s, t, z), [s, t], n, 2, data), n = [-side * r[0], -side * r[1], 0];
    m.quad(v(s0, t0, 0.2, [0, 0, 1]), v(s1, t0, 0.2, [0, 0, 1]), v(s1, t1, 0.2, [0, 0, 1]), v(s0, t1, 0.2, [0, 0, 1])); m.quad(v(s0, t0, 0, n), v(s1, t0, 0, n), v(s1, t0, 0.2, n), v(s0, t0, 0.2, n));
  }
}
const DRIVE = -52, SPAN = 300, NS = [[-105, 5, 3, 0], [0, 7.2, 1, 0], [105, 5.4, 2, 1]], EW = [[-180, 5, 3, 0], [-80, 5.2, 2, -1], [20, 6.8, 2, 0], [120, 5, 3, 0], [220, 5, 3, 0]];
function town(short = false) {
  const m = new Mesh(), r = rand(11);
  for (let y = -SPAN; y < SPAN; y += 20) for (let x = -SPAN; x < SPAN; x += 20) { const q = [[x, y], [x + 20, y], [x + 20, y + 20], [x, y + 20]].map((p) => m.vertex([p[0], p[1], -0.02], p, [0, 0, 1], 0, [0, 0, 0, 0])); m.quad(...q); }
  for (const [x, hw, c, o] of NS) road(m, [x, -SPAN], [x, SPAN], hw, c, o, [...EW.map(([y, w]) => [y + SPAN, w]), ...(x === 0 ? [[DRIVE + SPAN, 2.6]] : [])], x > 50);
  road(m, [0, DRIVE], [60, DRIVE], 2.6, 4, 0, [[0, 7.2]]);
  for (const [y, hw, c, o] of EW) road(m, [-SPAN, y], [SPAN, y], hw, c, o, NS.map(([x, w]) => [x + SPAN, w]));
  const xs = [-SPAN, ...NS.map((q) => q[0]), SPAN], ys = [-SPAN, ...EW.map((q) => q[0]), SPAN];
  for (let i = 0; i + 1 < xs.length; i++) for (let j = 0; j + 1 < ys.length; j++) {
    const x0 = xs[i] + 10.5, x1 = xs[i + 1] - 10.5, y0 = ys[j] + 9.5, y1 = ys[j + 1] - 9.5; let y = y0;
    while (y < y1 - 8) {
      const d = Math.min(y1 - y, 12 + r() * 22), mid = x0 + (x1 - x0) * (0.4 + 0.2 * r()), core = Math.max(0, 1 - Math.hypot(x0, y) / 240), h = () => { const k = r(); if (short) return 4.5 + r() * 9; return k < 0.25 ? 4.5 + r() * 4 : k < 0.72 ? 10 + r() * 16 : 24 + r() * 90 * (0.25 + core); };
      building(m, x0, y, mid - 2, y + d - 0.02, h(), (r() * 65535) | 0); if (r() < 0.9) building(m, mid + 2, y, x1, y + d - 0.02, h(), (r() * 65535) | 0); y += d + (r() < 0.2 ? 6 : 0);
    }
  }
  return { ...m.bytes(), box: [-SPAN, -SPAN, SPAN, SPAN] };
}
// ---- stand-in cars and people, in the frozen model layout ----
function model(kind) {
  const v = [], idx = [];
  const hull = (pts, col, limb = [0, 0]) => { for (const f of [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) {
    const [a, b, c] = f.map((k) => pts[k]), e = [0, 1, 2].map((k) => b[k] - a[k]), g = [0, 1, 2].map((k) => c[k] - a[k]); let n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]]; const l = Math.hypot(...n) || 1; n = n.map((q) => -q / l);
    const base = v.length; for (const k of f) v.push({ p: pts[k], n, col, limb }); idx.push(base, base + 1, base + 2, base, base + 2, base + 3); } };
  const box = (x0, y0, z0, x1, y1, z1, col, limb, tx = 0, ty0 = 0, ty1 = 0) => hull([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0 + tx, y0 + ty0, z1], [x1 - tx, y0 + ty0, z1], [x1 - tx, y1 - ty1, z1], [x0 + tx, y1 - ty1, z1]], col, limb);
  if (kind === 0) {
    const P = [255, 255, 255, 255], G = [20, 24, 28, 200], T = [22, 22, 22, 150];
    box(-0.9, -2.3, 0.28, 0.9, 2.3, 0.62, P); box(-0.9, -2.3, 0.62, 0.9, 2.3, 0.92, P, [0, 0], 0.08, 0.08, 0.2); box(-0.8, -1.7, 0.9, 0.8, 1.0, 1.36, G, [0, 0], 0.16, 0.45, 0.75); box(-0.63, -1.2, 1.36, 0.63, 0.22, 1.42, P, [0, 0], 0.05, 0.08, 0.08);
    for (const [x, y, id] of [[-0.9, 1.4, 1], [0.68, 1.4, 2], [-0.9, -1.4, 3], [0.68, -1.4, 4]]) for (let k = 0; k < 10; k++) { const a = k * 0.6283, b = a + 0.6283, c = (t, x1) => [x1, y + 0.33 * Math.cos(t), 0.33 + 0.33 * Math.sin(t)]; hull([[x, y, 0.33], [x + 0.22, y, 0.33], c(a, x + 0.22), c(a, x), [x, y, 0.33], [x + 0.22, y, 0.33], c(b, x + 0.22), c(b, x)], T, [id, 0.33]); }
    for (const s of [-1, 1]) { box(s * 0.68 - 0.17, 2.24, 0.62, s * 0.68 + 0.17, 2.32, 0.78, [240, 240, 235, 100]); box(s * 0.7 - 0.16, -2.32, 0.66, s * 0.7 + 0.16, -2.25, 0.82, [180, 20, 16, 90]); }
  } else {
    const S = [186, 140, 112, 50], C = [255, 255, 255, 40], J = [48, 54, 72, 45];
    box(-0.2, -0.11, 0.9, 0.2, 0.11, 1.48, C, [0, 0], -0.02); box(-0.09, -0.1, 1.53, 0.09, 0.1, 1.77, S, [0, 0], 0.02); box(-0.05, -0.05, 1.46, 0.05, 0.05, 1.55, S);
    for (const [s, id] of [[-1, 1], [1, 2]]) { box(s * 0.1 - 0.075, -0.08, 0.05, s * 0.1 + 0.075, 0.08, 0.92, J, [id, 0.9]); box(s * 0.1 - 0.05, -0.1, 0, s * 0.1 + 0.05, 0.17, 0.08, [30, 26, 24, 45], [id, 0.9]); }
    for (const [s, id] of [[-1, 3], [1, 4]]) { box(s * 0.26 - 0.05, -0.05, 0.92, s * 0.26 + 0.05, 0.05, 1.45, C, [id, 1.42]); box(s * 0.26 - 0.04, -0.04, 0.8, s * 0.26 + 0.04, 0.04, 0.92, S, [id, 1.42]); }
  }
  const buf = new ArrayBuffer(v.length * 28), f = new Float32Array(buf), i8 = new Int8Array(buf), u8 = new Uint8Array(buf);
  v.forEach((q, k) => { f.set(q.p, k * 7); for (let c = 0; c < 3; c++) i8[k * 28 + 12 + c] = Math.round(q.n[c] * 127); u8.set(q.col, k * 28 + 16); f.set(q.limb ?? [0, 0], k * 7 + 5); });
  return { kind, vertices: u8, indices: new Uint32Array(idx) };
}
function traffic(street = 0) {
  const list = [], r = rand(5), paints = [[196, 198, 200], [28, 30, 34], [150, 24, 22], [38, 62, 104], [225, 225, 222], [92, 96, 98], [70, 78, 62]], cloth = [[120, 40, 38], [46, 70, 96], [168, 160, 146], [38, 40, 44], [92, 104, 74], [176, 132, 60]];
  for (let y = -150; y < 160; y += 19 + r() * 16) { if (Math.abs(y - 20) < 14 || Math.abs(y + 80) < 12) continue; list.push([1.9, y, 0.06, 0, 0, 0, paints[(r() * 7) | 0], 1 + r()]); if (r() < 0.8) list.push([-1.9, y + 7, 0.06, Math.PI, 0, 0, paints[(r() * 7) | 0], 1 + r()]); }
  for (let x = -90; x < 90; x += 21) if (Math.abs(x) > 14) list.push([x, 17.6, 0.06, Math.PI / 2, 0, 0, paints[(r() * 7) | 0], 2.2]);
  for (let k = 0; k < 60; k++) { const s = r() < 0.5 ? -1 : 1, y = -150 + r() * 300; if (Math.abs(y - 20) < 9 || Math.abs(y + 80) < 8 || (y > -46 && y < -27)) continue; list.push([s * (7.7 + r() * 1.3), y, 0.2, r() < 0.5 ? 0 : Math.PI, 0, 10, cloth[(r() * 6) | 0], r()]); }
  if (street) for (let k = list.length - 1; k >= 0; k--) if (Math.abs(list[k][0]) > 12) list.splice(k, 1); else list[k][0] += street;
  const buf = new ArrayBuffer(list.length * 32), f = new Float32Array(buf), u8 = new Uint8Array(buf);
  list.forEach((q, i) => { f.set(q.slice(0, 6), i * 8); u8.set([...q[6], 255], i * 32 + 24); f[i * 8 + 7] = q[7]; });
  return { bytes: u8, count: list.length };
}
// ---- camera, as uni-drop makes it ----
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mul = (a, b) => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + (i % 4)] * b[(i >> 2) * 4 + k], 0));
const toward = (az, alt) => [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)];
export function uniforms({ eye, heading, pitch, fov = 1.05, sunAz, sunAlt, moonAz = 1.2, moonAlt = -0.5, lit = 0.6, time = 12, aspect = 16 / 9 }) {
  const u = new Float32Array(80), near = 0.1, far = 4000, f = toward(heading, pitch), r = [Math.cos(heading), -Math.sin(heading), 0], up = cross(r, f), b = f.map((q) => -q), t = 1 / Math.tan(fov / 2), p = (far + near) / (near - far), q = (2 * far * near) / (near - far);
  const view = [r[0], up[0], b[0], 0, r[1], up[1], b[1], 0, r[2], up[2], b[2], 0, -dot(r, eye), -dot(up, eye), -dot(b, eye), 1], back = [...r, 0, ...up, 0, ...b, 0, ...eye, 1];
  u.set(mul([t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, p, -1, 0, 0, q, 0], view), 0); u.set(eye, 16); u[19] = time;
  const sun = toward(sunAz, sunAlt), moon = toward(moonAz, moonAlt); u.set(sun, 20); u[23] = sunAlt; u.set(moon, 24); u[27] = lit;
  const la = 0.53, cl = Math.cos(la), sl = Math.sin(la); u.set([1, 0, 0, 0, sl, cl, 0, -cl, sl], 28);
  u[37] = near; u[38] = far; u.set(mul(back, [aspect / t, 0, 0, 0, 0, 1 / t, 0, 0, 0, 0, 0, 1 / q, 0, 0, -1, p / q]), 40); u.set([eye[0], eye[1], eye[2] - 1.7], 56);
  let l = (sun[2] > -0.02 || moon[2] < 0.02 ? sun : moon).slice(); l[2] = Math.max(l[2], 0.06); const n = Math.hypot(...l); l = l.map((k) => k / n);
  const h = Math.hypot(l[0], l[1]), R = [l[1] / h, -l[0] / h, 0], U = cross(l, R), s = 2 / 160, snap = (k) => Math.floor(k / (160 / 2048)) * (160 / 2048), c = [eye[0], eye[1], eye[2] - 1.7];
  u.set([R[0] * s, U[0] * s, -l[0] / 600, 0, R[1] * s, U[1] * s, -l[1] / 600, 0, R[2] * s, U[2] * s, -l[2] / 600, 0, -snap(dot(R, c)) * s, -snap(dot(U, c)) * s, dot(l, c) / 600, 1], 60); u[76] = fov;
  return u;
}
async function starField() {
  const rows = (await readFile(join(root, "data/hipparcos_bright.csv"), "utf8")).trim().split(/\r?\n/), head = rows.findIndex((q) => /ra/i.test(q)), names = rows[head].split(",").map((q) => q.trim().toLowerCase());
  const col = (re) => names.findIndex((q) => re.test(q)), ra = col(/^ra/), de = col(/^de/), mag = col(/mag/), bv = col(/b.?v/), list = [];
  for (const row of rows.slice(head + 1)) { const q = row.split(",").map(Number); if (!Number.isFinite(q[ra]) || !Number.isFinite(q[mag])) continue; const a = (q[ra] * Math.PI) / 180, d = (q[de] * Math.PI) / 180; list.push(Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d), q[mag], Number.isFinite(q[bv]) ? q[bv] : 0.6); }
  return new Float32Array(list);
}
const street = { eye: [8.4, -38, 1.75], heading: -0.10, pitch: 0.06 };
const SHOTS = {
  day: { ...street, sunAz: 3.35, sunAlt: 0.85, weather: { cloud: 0.25, wet: 0, visibilityM: 16000, wind: 3 } },
  dusk: { ...street, eye: [-8.3, -30, 1.75], heading: 0.12, sunAz: 5.1, sunAlt: 0.02, weather: { cloud: 0.35, wet: 0, visibilityM: 14000, wind: 3 } },
  night: { ...street, sunAz: 5.9, sunAlt: -0.5, moonAz: 0.02, moonAlt: 0.42, weather: { cloud: 0.05, wet: 0, visibilityM: 16000, wind: 2 } },
  wet: { ...street, eye: [2, -30, 1.7], heading: 0.02, pitch: -0.05, sunAz: 5.9, sunAlt: -0.35, weather: { cloud: 0.9, wet: 1, visibilityM: 5000, wind: 5 } },
  facade: { eye: [-2, 62, 1.75], heading: 1.25, pitch: 0.22, sunAz: 3.9, sunAlt: 0.7, weather: { cloud: 0.2, wet: 0, visibilityM: 16000, wind: 3 } },
  above: { eye: [-40, -150, 95], heading: 0.35, pitch: -0.42, sunAz: 4.2, sunAlt: 0.6, weather: { cloud: 0.3, wet: 0, visibilityM: 16000, wind: 3 }, aerial: true },
  lowrise: { eye: [-60, 28.6, 1.75], heading: 1.35, pitch: 0.06, sunAz: 3.6, sunAlt: 0.8, short: true, weather: { cloud: 0.3, wet: 0, visibilityM: 16000, wind: 3 } },
  edge: { eye: [2, 262, 1.75], heading: 0, pitch: 0.05, sunAz: 3.9, sunAlt: 0.5, weather: { cloud: 0.2, wet: 0, visibilityM: 16000, wind: 3 } },
  grey: { ...street, eye: [4, 2, 1.75], heading: 0.0, sunAz: 3.9, sunAlt: 0.6, weather: { cloud: 1, wet: 0.5, visibilityM: 6000, wind: 6 } },
  floor: { eye: [3, -4, 1.7], heading: 0.2, pitch: -0.42, sunAz: 4.2, sunAlt: 0.7, weather: { cloud: 0.1, wet: 0, visibilityM: 16000, wind: 3 } },
  sky: { eye: [0, 60, 40], heading: 0.02, pitch: 0.75, fov: 1.2, sunAz: 5.9, sunAlt: -0.5, moonAz: 0.1, moonAlt: 0.75, weather: { cloud: 0.12, wet: 0, visibilityM: 16000, wind: 2 } },
  medium: { ...street, eye: [2, -30, 1.7], heading: 0.02, pitch: 0.02, quality: "medium", sunAz: 5.9, sunAlt: -0.05, weather: { cloud: 0.4, wet: 0, visibilityM: 16000, wind: 3 } },
  low: { ...street, sunAz: 3.9, sunAlt: 0.85, quality: "low", weather: { cloud: 0.25, wet: 0, visibilityM: 16000, wind: 3 } },
  plain: { ...street, sunAz: 5.9, sunAlt: -0.5, moonAz: 0.02, moonAlt: 0.42, noFloat: true, weather: { cloud: 0.05, wet: 0, visibilityM: 16000, wind: 2 } },
};

const along = { side: 8.6, ahead: 24, turn: 0, pitch: 0.07, up: 1.72, sunAz: 3.75, sunAlt: 0.8, weather: { cloud: 0.25, wet: 0, visibilityM: 16000, wind: 3 } };
const REAL = {
  "real-day": along, "real-dusk": { ...along, side: -8.6, sunAz: 4.9, sunAlt: 0.05 }, "real-night": { ...along, side: 2, sunAz: 5.9, sunAlt: -0.45, moonAz: 0.5, moonAlt: 0.6, weather: { cloud: 0.1, wet: 0, visibilityM: 16000, wind: 2 } },
  "real-wet": { ...along, side: 2, pitch: 0, sunAz: 5.9, sunAlt: -0.3, weather: { cloud: 0.9, wet: 1, visibilityM: 6000, wind: 4 } },
  "real-medium": { ...along, ahead: 90, side: 2, quality: "medium" },
  "real-above": { ...along, side: 0, ahead: 0, up: 120, turn: 0.2, pitch: -0.5 }, "real-corner": { ...along, side: 9, ahead: 70, turn: 2.6, pitch: 0.12, sunAz: 2.4, sunAlt: 0.6 },
};
async function realPlace() {
  const at = (n) => readFile(join(out, "real", n)), meta = JSON.parse(await at("meta.json")), v = await at("cell.v"), i = await at("cell.i"), f = new Float32Array(new Uint8Array(v).buffer), models = [];
  for (const kind of [0, 1, 2, 3, 10]) { const q = await at(`m${kind}.i`); models.push({ kind, vertices: new Uint8Array(await at(`m${kind}.v`)), indices: new Uint32Array(new Uint8Array(q).buffer) }); }
  const [x, y, , h] = meta.roads[0], ground = (px, py) => { let best = 1e9, z = 0; for (let k = 0; k < f.length; k += STEP) { const kind = new Int8Array(f.buffer, k * 4 + 23, 1)[0]; if (kind !== 1 && kind !== 2) continue; const d = (f[k] - px) ** 2 + (f[k + 1] - py) ** 2; if (d < best) { best = d; z = f[k + 2]; } } return z; };
  const spot = (ahead, side) => [x + Math.sin(h) * ahead + Math.cos(h) * side, y + Math.cos(h) * ahead - Math.sin(h) * side], list = [], r = rand(9), paints = [[196, 198, 200], [28, 30, 34], [150, 24, 22], [38, 62, 104], [225, 225, 222], [92, 96, 98]], cloth = [[120, 40, 38], [46, 70, 96], [168, 160, 146], [38, 40, 44], [92, 104, 74]];
  for (let s = 10; s < 260; s += 17 + r() * 12) for (const side of [-1.9, 1.9]) { const [px, py] = spot(s + side, side); if (r() < 0.75) list.push([px, py, ground(px, py), side > 0 ? h : h + Math.PI, 0, r() < 0.6 ? 0 : r() < 0.6 ? 1 : r() < 0.6 ? 2 : 3, paints[(r() * 6) | 0], 1 + r()]); }
  for (let k = 0; k < 40; k++) { const [px, py] = spot(32 + r() * 220, (r() < 0.5 ? -1 : 1) * (7.6 + r() * 1.8)); list.push([px, py, ground(px, py), r() < 0.5 ? h : h + Math.PI, 0, 10, cloth[(r() * 5) | 0], r()]); }
  const buf = new ArrayBuffer(list.length * 32), g = new Float32Array(buf), u8 = new Uint8Array(buf); list.forEach((q, k) => { g.set(q.slice(0, 6), k * 8); u8.set([...q[6], 255], k * 32 + 24); g[k * 8 + 7] = q[7]; });
  const view = (shot) => { const [px, py] = spot(shot.ahead, shot.side); return { ...shot, eye: [px, py, ground(px, py) + shot.up], heading: h + shot.turn, aerial: true }; };
  return { cell: { vertices: new Uint8Array(v), indices: new Uint32Array(new Uint8Array(i).buffer), box: meta.photo }, cars: { bytes: u8, count: list.length }, models, view };
}

function units() {
  const cell = town(), f = new Float32Array(cell.vertices.slice().buffer), u16 = new Uint16Array(f.buffer), i8 = new Int8Array(f.buffer), roof = whole(roofs(f, u16, i8, STEP, cell.indices));
  const was = u16.slice(), t0 = performance.now(), lamps = whole(streets(f, u16, i8, STEP, cell.indices, () => false)), took = performance.now() - t0; let crossing = 0, drive = 0;
  for (let k = 0; k < f.length; k += STEP) if (i8[k * 4 + 23] === 1 && u16[k * 2 + 12] <= 3) {
    const y = f[k + 1], now = u16[k * 2 + 15], old = was[k * 2 + 15], own = NS.find(([c, w]) => Math.abs(Math.abs(f[k] - c) - w) < 0.01 && Math.abs(f[k + 3] - (y + SPAN)) < 0.01);
    if (own) assert.ok(Math.abs(f[k + 4] - (f[k] - own[0])) < 1e-3, "right of a northbound street is east, whichever way the mesh had it");
    if (!own || !old) continue;
    const real = Math.min(...EW.map(([c, w]) => Math.abs(y - c) - w)) * 10;
    if (own[0] === 0 && Math.abs(Math.abs(y - DRIVE) - 2.6 - old / 10) < 0.06 && Math.abs(real - old) > 1) { assert.ok(now >= 100 || old >= 100, `crosswalk at a driveway: ${now}`); drive++; } else assert.equal(now, old, `a real crossing changed at ${f[k]},${y}`);
    crossing++;
  }
  assert.ok(crossing > 100 && drive >= 4, `${crossing} ${drive}`);
  assert.ok(lamps.length / 4 > 60);
  for (let k = 0; k < lamps.length; k += 4) { const [x, y] = [lamps[k], lamps[k + 1]]; assert.ok(!NS.some(([c, w]) => Math.abs(x - c) < w) && !EW.some(([c, w]) => Math.abs(y - c) < w), `lamp on the carriageway at ${x},${y}`); }
  const cut = whole(tile(f, i8, STEP, cell.indices)), key = (a, t) => `${a[t]},${a[t + 1]},${a[t + 2]}`, before = new Set(), after = new Set();
  for (let t = 0; t < cell.indices.length; t += 3) { before.add(key(cell.indices, t)); after.add(key(cut.indices, t)); }
  assert.equal(cut.tiles.reduce((s, t) => s + t.count, 0), cell.indices.length); assert.deepEqual([...after].sort(), [...before].sort());
  assert.ok(roof.z.some((z) => z > 400));
  const sky = createSky(), a = new Float32Array(18), sun = new Float32Array(3), noon = [];
  sky.update(Math.sin(0.9), 16000, true); sky.ambient(0, 1, a); sky.sunlight(Math.sin(0.9), sun); noon.push(...a);
  assert.ok(a[14] > a[12] * 1.4, `noon sky is blue: ${a.slice(12, 15)}`); assert.ok(sun[0] > sun[2] && sun[2] > 8);
  sky.update(Math.sin(0.03), 16000, true); sky.ambient(0, 1, a); sky.sunlight(Math.sin(0.03), sun);
  assert.ok(sun[0] > sun[2] * 3, `low sun is red: ${sun}`); assert.ok(a[6] > a[9], "brighter towards the sun");
  sky.update(Math.sin(-0.5), 16000, true); sky.ambient(0, 1, a); assert.ok(a[13] < noon[13] * 1e-4, `deep night is dark: ${a[13]}`);
  console.log(`checks without a browser passed; streets() ${took.toFixed(1)} ms for ${cell.indices.length / 3} triangles, ${lamps.length / 4} lamps`);
}

// ---- odd inputs, long runs and leaks: --odd ----
async function odd(browser, port, made, stars, b64) {
  const page = await browser.newPage({ viewport: { width: 320, height: 180 } }), said = [], base = { ...street, sunAz: 3.35, sunAlt: 0.85 };
  page.on("console", (m) => { if ((m.type() === "error" || m.type() === "warning") && !/GPU stall due to ReadPixels/.test(m.text())) said.push(m.text()); }); page.on("pageerror", (e) => said.push(String(e)));
  await page.route("**/look-odd.html", (r) => r.fulfill({ contentType: "text/html", body: "<canvas width=160 height=90></canvas>" }));
  await page.goto(`http://127.0.0.1:${port}/look-odd.html`);
  const sweep = [-1.2, -0.3, -0.15, -0.08, -0.03, -0.015, 0, 0.02, 0.05, 0.12, 0.3, 0.8, 1.5, Math.PI / 2].map((a) => ({ a, u: b64(uniforms({ ...base, sunAlt: a, moonAlt: a < 0 ? 0.5 : -0.5 })) }));
  const got = await page.evaluate(async ({ cell, models, cars, stars, u, away, over, sweep }) => {
    const raw = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), floats = (s) => new Float32Array(raw(s).buffer), bad = [], notes = [], W = 160, H = 90;
    const gl = document.querySelector("canvas").getContext("webgl2", { antialias: false, alpha: false }), alive = {}, ext = gl.getExtension("WEBGL_lose_context");
    for (const kind of ["Texture", "Buffer", "Framebuffer", "Renderbuffer", "VertexArray", "Program", "Shader"]) {
      const set = (alive[kind] = new Set()), make = gl[`create${kind}`].bind(gl), drop = gl[`delete${kind}`].bind(gl);
      gl[`create${kind}`] = (...a) => { const t = make(...a); set.add(t); return t; }; gl[`delete${kind}`] = (t) => { set.delete(t); drop(t); };
    }
    let ran = 0; const living = () => Object.values(alive).map((s) => s.size).join(" "), wait = (n) => new Promise((ok) => gl.canvas.addEventListener(n, () => setTimeout(ok, 0), { once: true }));
    const { createLook } = await import("/look.js"), mesh = { vertices: raw(cell.v), indices: new Uint32Array(raw(cell.i).buffer), box: cell.box }, px = new Uint8Array(W * H * 4);
    const shapes = () => models.map((m) => ({ kind: m.kind, vertices: raw(m.v), indices: new Uint32Array(raw(m.i).buffer) })), frame = { u: floats(u), movers: raw(cars.v), moverCount: cars.count, weather: { cloud: 0.25, wet: 0, visibilityM: 16000, wind: 3 }, width: W, height: H };
    const step = async (name, run) => { ran++; try { const why = await run(); if (why) bad.push(`${name}: ${why}`); } catch (e) { bad.push(`${name}: threw ${e.message}`); } const e = gl.getError(); if (e && !gl.isContextLost()) bad.push(`${name}: gl error ${e}`); };
    const painted = (w, h) => { const c = new OffscreenCanvas(w, h), p = c.getContext("2d"); p.fillStyle = "#777"; p.fillRect(0, 0, w, h); return c; };
    let look = createLook(gl, { quality: "low" }); look.setModels(shapes()); look.setStars(floats(stars)); look.addCell("a", mesh);
    const shot = (more = {}) => { look.draw({ ...frame, ...more }); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); let m = 0; for (let i = 0; i < px.length; i += 4) m += px[i] + px[i + 1] + px[i + 2]; return m / (W * H * 3); };
    const plain = shot(), same = shot(), near = (m, k = 3) => (Math.abs(m - plain) < k ? "" : `brightness ${m.toFixed(1)}, was ${plain.toFixed(1)}`);
    await step("steady", () => near(same, 0.01));
    // One step of the player moves the shadow matrix by one texel of a 2048 map. Nothing in view may change, on a coarser map either.
    for (const k of [12, 13]) await step(`shadow edges hold still, ${k}`, () => { shot(); const still = px.slice(), b = floats(u); let off = 0; for (const n of [1, 2, 3]) { b[60 + k] += 2 / 2048; shot({ u: b }); for (let i = 0; i < px.length; i++) off = Math.max(off, Math.abs(px[i] - still[i])); } return off < 4 ? "" : `a pixel moves by ${off}`; });
    for (const [name, weather] of Object.entries({ none: undefined, null: null, empty: {}, notNumbers: { cloud: NaN, wet: NaN, visibilityM: NaN, wind: NaN }, noValues: { cloud: null, wet: null, visibilityM: null, wind: null }, wild: { cloud: -4, wet: -1, visibilityM: Infinity, wind: -1e9 } })) await step(`weather ${name}`, () => near(shot({ weather }), 25));
    await step("thick fog", () => { const m = shot({ weather: { cloud: 1, wet: 1, visibilityM: 0, wind: 99 } }); return m > 20 && m < 250 ? "" : `brightness ${m}`; });
    await step("weather after", () => near(shot()));
    // The weather may arrive while the sky is being redone for a new sun height.
    await step("the clock jumps in mid-sky", () => { const b = floats(sweep[4].u), first = shot({ u: b }); const c = floats(sweep[11].u); shot({ u: c }); c[22] += 0.002; shot({ u: c }); const m = shot({ u: b }); shot(); return Math.abs(m - first) < 2 ? "" : `brightness ${m.toFixed(1)}, was ${first.toFixed(1)}`; });
    await step("weather in mid-sky", () => { const b = floats(sweep[11].u); shot({ u: b }); b[22] += 0.002; let last = 0, worst = ""; for (let k = 0; k < 24; k++) { const m = shot({ u: b, weather: { ...frame.weather, visibilityM: k < 4 ? 16000 : 9000 } }); if (k && Math.abs(m - last) > 25) worst = `flash at frame ${k}: ${last.toFixed(1)} to ${m.toFixed(1)}`; last = m; } return worst; });
    for (const { a, u: b } of sweep) await step(`sun at ${a.toFixed(3)}`, () => { const m = shot({ u: floats(b) }); notes.push(`${a.toFixed(2)}:${m.toFixed(0)}`); return m > 12 && m < 215 ? "" : `brightness ${m}`; });
    await step("sun overhead, rounded up", () => { const b = floats(sweep[13].u); b[20] = b[21] = 0; b[22] = 1.0000001; const m = shot({ u: b }); return m > 40 && m < 215 ? "" : `brightness ${m}`; });
    // Seen from above. Left out, `street` changes nothing; each of its two halves changes the paint, and nothing beside the road.
    const above = (street, m = mesh) => { look.addCell("a", street ? { ...m, street } : m); shot({ u: floats(over), movers: null, moverCount: 0 }); return px.slice(); };
    /** Where two pictures differ: how many pixels, how many are brighter in the first and in the second, how far to the right those lie, and how yellow each picture is. */
    const compare = (a, b) => {
      const r = { n: 0, x: [0, 0], yellow: [0, 0] }, count = [0, 0], light = (p, i) => p[i] + p[i + 1] + p[i + 2], warm = (p, i) => (p[i] + p[i + 1] - 2 * p[i + 2]) / (light(p, i) + 1);
      for (let i = 0; i < a.length; i += 4) {
        const by = light(a, i) - light(b, i); if (Math.max(...[0, 1, 2].map((c) => Math.abs(a[i + c] - b[i + c]))) <= 8) continue;
        r.n++; r.yellow[0] += warm(a, i); r.yellow[1] += warm(b, i); if (by) { count[by > 0 ? 0 : 1]++; r.x[by > 0 ? 0 : 1] += (i / 4) % W; }
      }
      r.x = r.x.map((v, k) => Math.round(v / count[k])); r.by = count; r.yellow = r.yellow.map((v) => +(v / r.n).toFixed(2)); return r;
    };
    await step("the side and the paint of streets", () => {
      const none = above(null), usual = above({ left: false, white: false }), left = above({ left: true, white: false }), white = above({ left: false, white: true }), again = above(null);
      if (compare(none, usual).n || compare(none, again).n) return "left out is not the same as the usual paint";
      const side = compare(none, left), line = compare(none, white); notes.push(`paint ${JSON.stringify([side, line])}`);
      // The camera looks north along the middle of the street, the stop line lies before the crossing in the lanes that lead there.
      if (!(side.n > 20 && side.x[0] > side.x[1] + 15)) return `the stop line is not on the other side: ${JSON.stringify(side)}`;
      if (!(line.n > 20 && line.yellow[0] > 0.1 && line.yellow[1] < 0)) return `the line between the directions: ${JSON.stringify(line)}`;
      // The same once more where both are different, as in Britain and Japan.
      const both = above({ left: true, white: true }), turned = compare(white, both), bleached = compare(left, both); notes.push(`both ${JSON.stringify([turned, bleached])}`);
      if (!(turned.n > 20 && turned.x[0] > turned.x[1] + 15)) return `with white lines the stop line is not on the other side: ${JSON.stringify(turned)}`;
      return bleached.n > 20 && bleached.yellow[0] > 0.1 && bleached.yellow[1] < 0 ? "" : `the line between the directions on the left: ${JSON.stringify(bleached)}`;
    });
    await step("the edge lines of a one-way main road", () => {
      // The same street, told to be one: class 1, open along its points only.
      const vertices = mesh.vertices.slice(), view = new DataView(vertices.buffer), main = { ...mesh, vertices };
      for (let o = 0; o < vertices.length; o += 36) if (vertices[o + 23] === 1) { view.setUint16(o + 24, 1, true); view.setUint16(o + 28, 2, true); }
      // The line to the left of the drivers is yellow and the other one white, so white is where yellow was.
      const usual = above({ left: false, white: false }, main), got = compare(usual, above({ left: true, white: false }, main)), white = compare(above({ left: false, white: true }, main), usual); look.addCell("a", mesh);
      notes.push(`edges ${JSON.stringify([got, white])}`);
      if (!(got.n > 20 && got.x[0] > got.x[1] + 15)) return `the edge lines have not changed places: ${JSON.stringify(got)}`;
      // Where lines are white, both are: the yellow one becomes brighter and does not go.
      return white.n > 20 && white.by[0] > 9 * white.by[1] && white.yellow[1] > white.yellow[0] + 0.2 ? "" : `the yellow edge line has not become white: ${JSON.stringify(white)}`;
    });
    await step("the lower parts of a building take the style of the whole", () => {
      // The last word of a wall is the height of the whole building in decimetres, if that is more than its own.
      const told = (high) => { const vertices = mesh.vertices.slice(), view = new DataView(vertices.buffer); for (let o = 0; o < vertices.length; o += 36) if (vertices[o + 23] === 3) view.setUint32(o + 32, high(view.getUint16(o + 26, true)), true); look.addCell("a", { ...mesh, vertices }); shot({ movers: null, moverCount: 0 }); return px.slice(); };
      const usual = told(() => 0), own = compare(usual, told((h) => h)).n, more = compare(usual, told((h) => Math.max(h, 3300))).n; look.addCell("a", mesh); notes.push(`style ${own} ${more}`);
      return own === 0 && more > 0.05 * W * H ? "" : `${own} pixels change for a building's own height, and ${more} for a high one`;
    });
    await step("a bus has its doors at the kerb", () => {
      const one = (kind) => { const m = models[0], v = raw(m.v); return { kind, vertices: v, indices: new Uint32Array(raw(m.i).buffer).slice(0, kind === 4 ? 3 : 6) }; };
      const bus = frame.movers.slice(0, 32), f = new Float32Array(bus.buffer); f[0] = f[1] = 0; f[5] = 3;
      const count = (list, street) => { look.setModels(list.map(one)); look.addCell("a", street ? { ...mesh, street } : mesh); shot({ movers: null, moverCount: 0 }); const none = look.stats().triangles; shot({ movers: bus, moverCount: 1 }); return look.stats().triangles - none; };
      const [right, left, old] = [count([3, 4], null), count([3, 4], { left: true, white: true }), count([3], { left: true, white: true })];
      // It is the block it drives in that counts, not one beside it.
      look.addCell("b", { vertices: mesh.vertices.slice(0, 0), indices: mesh.indices.slice(0, 0), box: [500, -100, 700, 100], street: { left: true, white: true } }); const beside = count([3, 4], null); look.removeCell("b");
      look.setModels(shapes()); look.addCell("a", mesh);
      return left < right && old === right && beside === right ? near(shot()) : `triangles: right ${right}, left ${left}, without the second shape ${old}, beside a block on the left ${beside}`;
    });
    await step("no movers", () => near(shot({ movers: null, moverCount: 5 }), 10));
    await step("emptied movers", () => near(shot({ movers: new Uint8Array(0), moverCount: 5 }), 10));
    await step("count beyond the bytes", () => near(shot({ moverCount: 1e6 })));
    await step("negative count", () => near(shot({ moverCount: -3 }), 10));
    await step("movers off a word", () => { const b = new Uint8Array(frame.movers.length + 1); b.set(frame.movers, 1); return near(shot({ movers: b.subarray(1) })); });
    await step("odd kinds", () => { const b = frame.movers.slice(), f = new Float32Array(b.buffer); [NaN, -1, 20, 255, 1e30, Infinity].forEach((k, i) => { f[i * 8 + 5] = k; }); return near(shot({ movers: b }), 10); });
    await step("thousands of movers", () => { const b = new Uint8Array(3000 * 32); for (let i = 0; i < 3000; i++) b.set(frame.movers.subarray((i % cars.count) * 32, (i % cars.count) * 32 + 32), i * 32); return near(shot({ movers: b, moverCount: 3000 }), 10); });
    await step("sizes", () => { for (const [width, height] of [[0, 0], [-4, 9], [NaN, 9], [1, 1], [3, 700], [700, 3], [161.5, 90.25]]) look.draw({ ...frame, width, height }); return near(shot()); });
    await step("resizing leaks nothing", () => { const before = living(); for (let k = 0; k < 30; k++) look.draw({ ...frame, width: 40 + k * 8, height: 30 + k * 4 }); shot(); return living() === before ? "" : `${before} became ${living()}`; });
    await step("cells and photos leak nothing", () => {
      look.setAerial("a", painted(64, 64)); shot(); const before = living(), was = JSON.stringify(look.stats());
      for (let k = 0; k < 12; k++) { look.addCell("a", mesh); look.setAerial("a", painted(300, 17)); look.addCell("b", mesh); look.removeCell("b"); look.setAerial("a", painted(1, 1)); look.setAerial("a", painted(64, 64)); look.setModels(shapes()); look.setStars(floats(stars)); }
      shot(); const now = JSON.stringify(look.stats()); const left = living(); look.removeCell("a"); look.addCell("a", mesh); return left !== before ? `${before} became ${left}` : was !== now ? `${was} became ${now}` : near(shot());
    });
    await step("photo for no cell", () => { if (look.setAerial("nowhere", new OffscreenCanvas(4, 4)) || look.setAerial("a", null)) return "accepted"; look.removeCell("nowhere"); });
    await step("empty cell", () => { look.addCell("void", { vertices: new Uint8Array(0), indices: new Uint32Array(0), box: [0, 0, 1, 1] }); const m = near(shot()); look.removeCell("void"); return m; });
    for (const [name, spoil] of Object.entries({ "half a vertex": (c) => { c.vertices = c.vertices.slice(0, -5); }, "index out of range": (c) => { c.indices[7] = 4e9; }, "not a position": (c) => { new Float32Array(c.vertices.buffer)[0] = NaN; }, "endless position": (c) => { new Float32Array(c.vertices.buffer)[1] = Infinity; }, "endless street": (c) => { const k = new Int8Array(c.vertices.buffer), f = new Float32Array(c.vertices.buffer); for (let v = 0; v < f.length; v += 9) if (k[v * 4 + 23] === 1) { f[v + 3] = Infinity; break; } }, "half a triangle": (c) => { c.indices = c.indices.slice(0, -1); } }))
      await step(name, () => { const c = { vertices: mesh.vertices.slice(), indices: mesh.indices.slice(), box: mesh.box }; spoil(c); let words = ""; try { look.addCell("a", c); } catch (e) { words = e.message; } const m = near(shot()); return words ? m : "taken without a word"; });
    await step("no shapes, no stars", () => { look.setModels([]); look.setStars(new Float32Array(0)); const m = near(shot(), 10); look.setModels(shapes()); look.setStars(floats(stars)); return m || near(shot()); });
    await step("nothing near", () => { const m = shot({ u: floats(away) }); return m > 5 && m < 250 ? near(shot()) : `brightness ${m}`; });
    await step("changes while the context is away", async () => {
      const gone = wait("webglcontextlost"); ext.loseContext(); await gone; look.addCell("a", mesh); look.addCell("b", mesh); look.removeCell("b"); look.setAerial("a", painted(9, 9)); look.setModels(shapes()); look.setStars(floats(stars)); look.draw(frame);
      const here = wait("webglcontextrestored"); ext.restoreContext(); await here; look.addCell("a", mesh); return near(shot());
    });
    await step("made while the context is away", async () => {
      look.dispose(); const keep = (e) => e.preventDefault(); gl.canvas.addEventListener("webglcontextlost", keep, { once: true }); const gone = wait("webglcontextlost"); ext.loseContext(); await gone; look = createLook(gl, { quality: "low" }); look.setModels(shapes()); look.setStars(floats(stars)); look.addCell("a", mesh); look.draw(frame);
      const here = wait("webglcontextrestored"); ext.restoreContext(); await here; return near(shot());
    });
    await step("dispose leaves nothing", () => { look.dispose(); for (const s of Object.values(alive)) s.clear(); look = createLook(gl, { quality: "medium" }); look.setModels(shapes()); look.setStars(floats(stars)); look.addCell("a", mesh); look.setAerial("a", painted(8, 8)); shot(); look.dispose(); look.draw(frame); look.addCell("z", mesh); look.removeCell("z"); look.setModels([]); return /^[0 ]+$/.test(living()) ? "" : `left ${Object.keys(alive).join(" ")}: ${living()}`; });
    return { bad, notes, ran };
  }, { cell: { v: b64(made.cell.vertices), i: b64(made.cell.indices), box: made.cell.box }, models: made.models.map((m) => ({ kind: m.kind, v: b64(m.vertices), i: b64(m.indices) })), cars: { v: b64(made.cars.bytes), count: made.cars.count }, stars: b64(stars), u: b64(uniforms(base)), away: b64(uniforms({ ...base, eye: [9e4, -9e4, 60] })), over: b64(uniforms({ ...base, eye: [0, 1, 11], pitch: -1.3 })), sweep });
  await page.close(); const bad = [...got.bad, ...said.slice(0, 5)];
  console.log(`odd inputs: brightness by sun altitude ${got.notes.join(" ")}${bad.length ? `\n  FAILED ${bad.join("\n  FAILED ")}` : ` all ${got.ran} steps passed`}`);
  return bad.length;
}

// ---- water, trees, signals, mapped lamps and cover on the made-up riverside: --nature ----
async function nature(browser, port, stars, b64) {
  const W = 320, H = 180, cell = riverside({ Mesh, road, building, rand }), models = natureModels(), page = await browser.newPage({ viewport: { width: W, height: H } }), said = [], still = { cloud: 0, wet: 0, visibilityM: 16000, wind: 0 };
  page.on("console", (m) => { if ((m.type() === "error" || m.type() === "warning") && !/GPU stall due to ReadPixels/.test(m.text())) said.push(m.text()); }); page.on("pageerror", (e) => said.push(String(e)));
  await page.route("**/look-nature.html", (r) => r.fulfill({ contentType: "text/html", body: `<canvas width=${W} height=${H}></canvas>` })); await page.goto(`http://127.0.0.1:${port}/look-nature.html`);
  const at = (shot) => b64(uniforms({ ...shot, time: shot.time ?? 12 })), facing = { eye: [0, -9, 4.6], heading: 0, pitch: 0.02, fov: 0.5, sunAz: 3, sunAlt: 0.8 };
  // One signal 9 m in front of the eye, its lamps towards us: which lamp is lit when, by the contract's own words.
  const clock = []; for (const group of [0, 1]) for (const offset of [0, 33]) for (const t of [0.2, 19.8, 20.2, 22.8, 23.2, 24.8, 25.2, 44.8, 45.2, 47.8, 48.2, 49.8, 61, 97.6]) { const k = (t + offset / 2) % 50, from = group * 25; clock.push({ group, offset, t, want: k >= from && k < from + 20 ? "green" : k >= from + 20 && k < from + 23 ? "amber" : "red" }); }
  const got = await page.evaluate(async ({ cell, models, stars, views, clock, still, town, W, H }) => {
    const raw = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), floats = (s) => new Float32Array(raw(s).buffer), bad = [], notes = {}, px = new Uint8Array(W * H * 4), gl = document.querySelector("canvas").getContext("webgl2", { antialias: false, alpha: false }), alive = {};
    for (const kind of ["Texture", "Buffer", "Framebuffer", "Renderbuffer", "VertexArray", "Program", "Shader"]) { const set = (alive[kind] = new Set()), make = gl[`create${kind}`].bind(gl), drop = gl[`delete${kind}`].bind(gl); gl[`create${kind}`] = (...a) => { const t = make(...a); set.add(t); return t; }; gl[`delete${kind}`] = (t) => { set.delete(t); drop(t); }; }
    let ran = 0; const living = () => Object.values(alive).map((s) => s.size).join(" "), wait = (n) => new Promise((ok) => gl.canvas.addEventListener(n, () => setTimeout(ok, 0), { once: true })), ext = gl.getExtension("WEBGL_lose_context");
    const step = async (name, run) => { ran++; try { const why = await run(); if (why) bad.push(`${name}: ${why}`); } catch (e) { bad.push(`${name}: threw ${e.message}`); } const e = gl.getError(); if (e && !gl.isContextLost()) bad.push(`${name}: gl error ${e}`); };
    const { createLook } = await import("/look.js"), shapes = () => models.map((m) => ({ kind: m.kind, vertices: raw(m.v), indices: new Uint32Array(raw(m.i).buffer) }));
    const whole = { vertices: raw(cell.v), indices: new Uint32Array(raw(cell.i).buffer), box: cell.box, props: raw(cell.props), cover: { side: 256, pixels: raw(cell.cover) } }, kinds = new Int8Array(whole.vertices.buffer);
    const dry = { ...whole, indices: whole.indices.filter((_, i) => kinds[whole.indices[i - (i % 3)] * 36 + 23] !== 6) }, treeless = { ...whole, props: null };
    let look = createLook(gl, { quality: "high" }); look.setModels(shapes()); look.setStars(floats(stars));
    const shot = (view, more = {}) => { const u = floats(views[view]); if (more.t !== undefined) u[19] = more.t; look.draw({ u, movers: null, moverCount: 0, weather: { ...still, ...more.weather }, width: more.w ?? W, height: more.h ?? H, detail: more.detail, calm: more.calm, spare: more.spare }); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); return px.slice(); };
    const share = (a, b, by = 12, keep = () => true) => { let n = 0, all = 0; for (let i = 0; i < a.length; i += 4) if (keep(i)) { all++; if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > by) n++; } return n / Math.max(1, all); };
    const mean = (a, b, keep = () => true) => { let s = 0, n = 0; for (let i = 0; i < a.length; i += 4) if (keep(i)) { s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); n += 3; } return s / Math.max(1, n); };
    const put = (c) => { look.removeCell("a"); look.addCell("a", c); };

    let lake, full;
    for (const view of ["bank", "bankDusk", "bankNight"]) await step(`water is seen, ${view}`, () => { put({ ...dry, props: null }); const without = shot(view); put(treeless); const withIt = shot(view), s = share(withIt, without, 6), top = share(withIt, without, 6, (i) => i / 4 / W > H * 0.8); if (view === "bank") lake = Array.from({ length: W * H }, (_, i) => Math.abs(withIt[i * 4] - without[i * 4]) + Math.abs(withIt[i * 4 + 2] - without[i * 4 + 2]) > 14); notes[`water ${view}`] = s; return s > 0.12 && top === 0 ? "" : `${s} of the picture, ${top} of the sky`; });
    const onLake = (i) => lake[i / 4];
    await step("waves move, and hardly for less motion", () => {
      put(treeless); const wind = { wind: 6 }, a = shot("bank", { t: 12, weather: wind }), b = shot("bank", { t: 12.6, weather: wind }), c = shot("bank", { t: 12, weather: wind, calm: true }), d = shot("bank", { t: 12.6, weather: wind, calm: true }), run = mean(a, b, onLake), slow = mean(c, d, onLake);
      notes.waves = [run, slow]; return run > 1 && slow < run * 0.45 && slow > 0 ? "" : `${run} and ${slow}`;
    });
    await step("wind roughens the water", () => { const a = shot("bank", { weather: { wind: 0 } }), b = shot("bank", { weather: { wind: 14 } }), s = mean(a, b, onLake); return s > 1.5 ? "" : `${s}`; });
    await step("rain is seen on the water", () => { const a = shot("bank", { weather: { cloud: 1 } }), b = shot("bank", { weather: { cloud: 1, wet: 1 } }), s = mean(a, b, onLake); return s > 0.5 ? "" : `${s}`; });
    for (const view of ["park", "parkDusk", "parkNight"]) await step(`trees are seen, ${view}`, () => { put(treeless); const without = shot(view); put(whole); full = shot(view); const s = share(full, without), n = look.stats(); notes[`trees ${view}`] = [s, n.wholeTrees, n.trees]; return s > 0.15 && n.wholeTrees > 5 && n.trees > 100 ? "" : `${s} of the picture, ${JSON.stringify(n)}`; });
    await step("far trees alone are seen", () => { put(treeless); const without = shot("bird"); put(whole); const s = share(shot("bird"), without), n = look.stats(); return s > 0.02 && !n.wholeTrees ? "" : `${s}, ${n.wholeTrees} whole`; });
    await step("leaves sway, and stand for less motion", () => { put({ ...dry }); const w = { wind: 9 }, up = (i) => i / 4 / W > H * 0.55, run = mean(shot("park", { t: 12, weather: w }), shot("park", { t: 13, weather: w }), up), none = mean(shot("park", { t: 12, weather: w, calm: true }), shot("park", { t: 13, weather: w, calm: true }), up); notes.sway = [run, none]; return run > 1 && none < 0.05 ? "" : `${run} and ${none}`; });
    await step("trees throw shadows", () => { put(whole); const a = shot("park"); put({ ...whole, props: null }); const b = shot("park"); let dark = 0, all = 0; for (let j = 20; j < 70; j++) for (let i = 60; i < 150; i++) { const k = (j * W + i) * 4; all++; if (a[k + 1] < b[k + 1] * 0.7) dark++; } return dark / all > 0.12 ? "" : `${dark / all}`; });
    await step("cover is seen", () => { put({ ...whole, props: null }); const a = shot("bird"); put({ ...whole, props: null, cover: { side: 256, pixels: new Uint8Array(256 * 256 * 4) } }); const b = shot("bird"); put({ ...whole, props: null, cover: null }); const c = shot("bird"), s = share(a, b, 8), none = share(b, c, 0); return s > 0.05 && none === 0 ? "" : `${s}, empty against none ${none}`; });
    // Bare ground from above, north up: only the north-west quarter is sand.
    await step("cover lies the right way round", () => {
      const f = new Float32Array(36), marks = new Int8Array(f.buffer), pixels = new Uint8Array(256 * 256 * 4); [[-100, -100], [100, -100], [100, 100], [-100, 100]].forEach(([x, y], k) => { f.set([x, y, 0, x, y], k * 9); marks.set([0, 0, 127, 0], k * 36 + 20); });
      for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) pixels[(j * 256 + i) * 4 + (i < 128 && j < 128 ? 2 : 1)] = 255;
      look.removeCell("a"); look.addCell("flat", { vertices: new Uint8Array(f.buffer), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), box: [-100, -100, 100, 100], props: null, cover: { side: 256, pixels } }); const p = shot("down"); look.removeCell("flat");
      const sum = (x, y) => { let s = 0; for (let b = -4; b < 5; b++) for (let a = -4; a < 5; a++) { const k = ((Math.round(y * H) + b) * W + Math.round(x * W) + a) * 4; s += p[k] + p[k + 1] + p[k + 2]; } return s / 243; }, q = [sum(0.4, 0.7), sum(0.6, 0.7), sum(0.4, 0.3), sum(0.6, 0.3)];
      return q[0] > Math.max(q[1], q[2], q[3]) * 1.4 ? "" : `${q}`;
    });
    // Bare ground from above once more. Houses are 20 m wide and 6 m high; a picture is 530 by 300 m, and what is counted lies clear of them.
    const metre = H / (520 * Math.tan(0.525)), flat = (key, [x0, y0, x1, y1], houses, cover = null) => {
      const boxes = [[x0, y0, x1, y1, 0, 0], ...houses.filter(([x, y]) => x >= x0 && x < x1 && y >= y0 && y < y1).map(([x, y]) => [x, y, x + 20, y + 20, 6, 4])], f = new Float32Array(boxes.length * 36), marks = new Int8Array(f.buffer), data = new Uint16Array(f.buffer), order = [];
      boxes.forEach(([w, s, e, n, z, kind], b) => { [[w, s], [e, s], [e, n], [w, n]].forEach(([x, y], k) => { const v = b * 4 + k; f.set([x, y, z, x, y], v * 9); marks.set([0, 0, 127, kind], v * 36 + 20); if (kind) data.set([(w + 700) * 40 + s + 700, z * 10, 0, 0], v * 18 + 12); }); order.push(b * 4, b * 4 + 1, b * 4 + 2, b * 4, b * 4 + 2, b * 4 + 3); });
      look.addCell(key, { vertices: new Uint8Array(f.buffer), indices: new Uint32Array(order), box: [x0, y0, x1, y1], props: null, cover });
    }, HOME = [-200, -200, 200, 200], see = ({ houses = [], blocks = [HOME], photo = null, cover = null, from = "down", weather = {} }) => {
      look.removeCell("a"); blocks.forEach((box, k) => flat(`flat ${k}`, box, houses, cover)); if (photo) look.setAerial("flat 0", photo);
      const p = shot(from, { weather }); blocks.forEach((_, k) => look.removeCell(`flat ${k}`)); return p;
    }, square = (visit, [x, y] = [0, 0], reach = 40) => { const r = Math.round(reach * metre), i0 = Math.round(W / 2 + x * metre), j0 = Math.round(H / 2 + y * metre); for (let j = j0 - r; j < j0 + r; j++) for (let i = i0 - r; i < i0 + r; i++) visit((j * W + i) * 4); };   // rows from the bottom, the south
    /** The part of a square that is earth or grass and not paving. */
    const open = (p, at, reach) => { let n = 0, all = 0; square((k) => { all++; if (p[k + 2] < 0.84 * Math.max(p[k], p[k + 1])) n++; }, at, reach); return n / all; };
    const grid = (pitch, on = () => true) => { const list = []; for (let y = -600; y < 600; y += pitch) for (let x = -600; x < 600; x += pitch) if (on(x + 10, y + 10)) list.push([x, y]); return list; }, thick = grid(25, (x, y) => Math.max(Math.abs(x), Math.abs(y)) > 54), sheet = (colour) => { const c = new OffscreenCanvas(256, 256), pen = c.getContext("2d"); pen.fillStyle = colour; pen.fillRect(0, 0, 256, 256); return c; };
    await step("between many houses bare ground is paved, by a farm and between few it stays as it is", () => {
      const empty = see({}), none = open(empty), farm = open(see({ houses: [[90, 90]] })), many = open(see({ houses: thick }));
      // One house to 52 m each way, a seventh of the ground: just below where the dice begin to turn.
      const few = see({ houses: grid(52) }), spots = [-96, -44, 8, 60, 112].flatMap((x) => [-96, -44, 8, 60].map((y) => [x + 2, y + 2])), thin = spots.map((at) => [open(few, at, 7), open(empty, at, 7)]), off = Math.max(...thin.map(([a, b]) => Math.abs(a - b)));
      notes.yards = [none, farm, many, off]; notes.thin = thin.reduce((a, [, b]) => a + b, 0) / thin.length;
      return none > 0.4 && Math.abs(farm - none) < 0.02 && many < none * 0.4 && off < 0.03 && notes.thin > 0.3 ? "" : `${notes.yards} ${notes.thin}`;
    });
    await step("what a photo shows is not weighed, from afar and close by", () => {
      const earth = open(see({ houses: thick, photo: sheet("#8a7850") })), slabs = open(see({ photo: sheet("#777") })), near = [open(see({ from: "feet" })), open(see({ from: "feet", photo: sheet("#777") }))];
      notes.photo = [earth, slabs, ...near]; return earth > 0.9 && slabs < 0.1 && near[0] > 0.9 && near[1] < 0.1 ? "" : `${notes.photo}`;
    });
    // The right way round: houses in the north alone, then in the east alone, each time with a clear square of 68 m among them.
    await step("houses pave the ground on their own side", () => {
      const half = (east) => grid(25, (x, y) => { const [u, v] = east ? [x, y] : [y, x]; return u > 40 && (Math.abs(u - 115) > 44 || Math.abs(v) > 44); }), north = see({ houses: half(false) }), east = see({ houses: half(true) });
      notes.sides = [open(north, [0, 115], 20), open(north, [0, -115], 20), open(east, [115, 0], 20), open(east, [-115, 0], 20)];
      return notes.sides[0] < 0.1 && notes.sides[1] > 0.6 && notes.sides[2] < 0.1 && notes.sides[3] > 0.6 ? "" : `${notes.sides}`;
    });
    // The same ground and houses, once as one block and once cut in two or four through the middle of the picture: nobody may see the cut.
    await step("where blocks meet the ground does not change", () => {
      const ways = { east: (x) => x > 20, west: (x) => x < -20, north: (x, y) => y > 20, south: (x, y) => y < -20, corner: (x, y) => x > 20 && y > 20 };
      const cuts = { "side by side": [[-300, -300, 0, 300], [0, -300, 300, 300]], "one above the other": [[-300, -300, 300, 0], [-300, 0, 300, 300]], "four, of other widths": [[-300, -300, 40, 0], [40, -300, 300, 0], [-300, 0, -30, 300], [-30, 0, 300, 300]] };
      notes.cuts = {}; let worst = 0, least = 1;
      for (const [way, on] of Object.entries(ways)) {
        const houses = grid(25, on), one = see({ houses, blocks: [[-300, -300, 300, 300]] }), bare = see({ blocks: [[-300, -300, 300, 300]] });
        const strip = (a, b) => share(a, b, 12, (i) => Math.abs((i / 4 % W - W / 2) / metre) < 18 || Math.abs((Math.floor(i / 4 / W) - H / 2) / metre) < 18); least = Math.min(least, strip(one, bare));
        for (const [cut, blocks] of Object.entries(cuts)) { const s = strip(see({ houses, blocks }), one); worst = Math.max(worst, s); notes.cuts[`${way}, ${cut}`] = s; }
      }
      notes.cuts.houses = least; return worst < 0.01 && least > 0.1 ? "" : JSON.stringify(notes.cuts);
    });
    await step("mapped paving and sand look the same among houses and alone, in rain as well", () => {
      const all = (k) => { const pixels = new Uint8Array(256 * 256 * 4); for (let i = k; i < pixels.length; i += 4) pixels[i] = 255; return { side: 256, pixels }; }, off = [];
      for (const k of [2, 3]) for (const wet of [0, 1]) { const [a, b] = [thick, []].map((houses) => see({ houses, cover: all(k), weather: { cloud: 1, wet } })); let n = 0, m = 0; square((i) => { m++; if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 6) n++; }, [0, 0], 30); off.push(n / m); }
      notes.mapped = off; return Math.max(...off) < 0.01 ? "" : `${off}`;
    });
    // Squares of lawn or wood, 12 m wide, from eye height. A mirror of the sky along their edges is a line of pale specks.
    await step("no pale line runs along the edge of a mapped lawn or wood in rain", () => {
      const squares = (k) => { const pixels = new Uint8Array(256 * 256 * 4); for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) if ((i >> 3) % 2 !== (j >> 3) % 2) pixels[(j * 256 + i) * 4 + k] = 255; return { side: 256, pixels }; };
      const specks = (p) => { const lum = (k) => p[k] * 0.3 + p[k + 1] * 0.59 + p[k + 2] * 0.11; let n = 0; for (let j = 4; j < H * 0.45; j++) for (let i = 4; i < W - 4; i++) { const k = (j * W + i) * 4, l = lum(k) - 25; if (l > lum(k + 12) && l > lum(k - 12) && l > lum(k + 12 * W) && l > lum(k - 12 * W)) n++; } return n; };
      const rain = { cloud: 0.9, wet: 1 }, count = (cover) => [0, 1].reduce((n, k) => n + specks(see({ from: `meadow${k}`, weather: rain, cover })), 0);
      notes.specks = [null, squares(0), squares(1)].map(count); return Math.max(...notes.specks) < 30 ? "" : `${notes.specks}`;
    });
    await step("signals keep the clock", () => {
      const wrong = [];
      for (const night of [false, true]) for (const { group, offset, t, want } of clock) {
        const props = new Uint8Array(32), f = new Float32Array(props.buffer); f.set([0, 0, 0, 0, 1, 40]); props.set([group, offset, 0, 0], 24); f[7] = 1; look.addCell("s", { vertices: new Uint8Array(0), indices: new Uint32Array(0), box: [-50, -50, 50, 50], props, cover: null });
        const p = shot(night ? "signalNight" : "signal", { t }), n = { red: 0, amber: 0, green: 0 }; for (let i = 0; i < p.length; i += 4) { const [r, g, b] = [p[i], p[i + 1], p[i + 2]]; if (r > 130 && g < r * 0.5) n.red++; else if (r > 130 && g > r * 0.5 && b < g * 0.6 && g < r * 0.95) n.amber++; else if (g > 130 && r < g * 0.75 && b < g * 0.95) n.green++; }
        const best = Object.keys(n).sort((a, b) => n[b] - n[a])[0]; if (best !== want || n[want] < 4 || Object.keys(n).some((k) => k !== want && n[k] > n[want] * 0.4)) wrong.push(`${night ? "night" : "day"} group ${group} offset ${offset} at ${t}: ${JSON.stringify(n)}, not ${want}`);
      }
      look.removeCell("s"); notes.clock = clock.length * 2; return wrong.slice(0, 4).join("; ");
    });
    await step("mapped lamps stand instead of invented ones", () => { look.removeCell("a"); const c = { vertices: raw(town.v), indices: new Uint32Array(raw(town.i).buffer), box: town.box }; look.addCell("a", c); shot("street"); const invented = look.stats().lamps, props = new Uint8Array(32), f = new Float32Array(props.buffer); f.set([8, -20, 0.2, -1.5, 1, 41, 0, 1]); const dark = shot("streetNight"); look.addCell("a", { ...c, props }); const p = shot("streetNight"), left = look.stats().lamps; return invented > 10 && left === 0 && share(p, dark) > 0.05 ? "" : `${invented} invented, ${left} left, ${share(p, dark)}`; });
    await step("no props, no calls", () => { look.addCell("a", { vertices: raw(town.v), indices: new Uint32Array(raw(town.i).buffer), box: town.box }); shot("street"); const n = look.stats(); return n.trees || n.wholeTrees || n.signals ? JSON.stringify(n) : ""; });

    // Budget: 3,500 trees, 120 signals and 260 lamps in one cell, against the same cell without them.
    const crowd = raw(town.crowd), base = { vertices: raw(town.v), indices: new Uint32Array(raw(town.i).buffer), box: town.box };
    await step("a crowded cell stays within its calls", () => { let most = 0; for (const v of ["street", "streetNight", "over"]) { look.addCell("a", base); shot(v); const plain = look.stats().drawCalls; look.addCell("a", { ...base, props: crowd }); shot(v); most = Math.max(most, look.stats().drawCalls - plain); } notes.calls = most; return most <= 12 ? "" : `${most} more draw calls`; });
    await step("looking away draws none", () => { shot("away"); const n = look.stats(); return n.trees === 0 ? "" : `${n.trees}`; });
    // Culled by plots of an eighth of a cell; half of this cell lies within reach in the thick air.
    await step("nothing is drawn beyond the haze", () => { shot("over"); const clear = look.stats().trees; shot("over", { weather: { visibilityM: 250 } }); const thick = look.stats().trees; notes.haze = [clear, thick]; return thick < clear * 0.5 ? "" : `${clear}, then ${thick}`; });
    // Far trees are thinned while drawing, so it is the picture that tells: how much of it trees cover.
    await step("weak machines get fewer trees", () => { const open = { vertices: new Uint8Array(0), indices: new Uint32Array(0), box: base.box }; look.addCell("a", open); const none = shot("over"); look.addCell("a", { ...open, props: crowd }); const all = share(shot("over"), none), some = share(shot("over", { detail: 0.25 }), none); shot("street"); const near1 = look.stats().wholeTrees; shot("street", { detail: 0.4 }); const near2 = look.stats().wholeTrees; notes.detail = [all, some, near1, near2]; return some < all * 0.85 && some > 0.05 && near2 < near1 ? "" : `${all} to ${some}, whole ${near1} to ${near2}`; });
    await step("script time", () => {
      const run = (c) => { look.addCell("a", c); const u = floats(views.street), all = []; for (let k = 0; k < 60; k++) { u[17] = -38 + k * 0.4; u[57] = u[17]; const t = performance.now(); look.draw({ u, movers: null, moverCount: 0, weather: still, width: 32, height: 18 }); const took = performance.now() - t; gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); if (k > 5) all.push(took); } all.sort((a, b) => a - b); return { mid: all[all.length >> 1], high: all[Math.floor(all.length * 0.95)], worst: all.at(-1) }; };
      const plain = run(base), full = run({ ...base, props: crowd }); notes.script = { plain, full }; return full.mid - plain.mid < 1.5 && full.high - plain.high < 1.5 ? "" : JSON.stringify(notes.script);
    });
    await step("odd props", () => {
      const soil = (fn) => { const p = whole.props.slice(), f = new Float32Array(p.buffer); fn(f, p); return p; }, list = { nan: soil((f) => { for (let i = 0; i < f.length; i += 80) f[i] = NaN; }), endless: soil((f) => { f[4] = Infinity; f[15] = -1; }), kinds: soil((f) => { for (let i = 5; i < f.length; i += 24) f[i] = [NaN, -1, 7, 33, 99][i % 5]; }), short: whole.props.subarray(0, 77), empty: new Uint8Array(0), off: (() => { const b = new Uint8Array(whole.props.length + 1); b.set(whole.props, 1); return b.subarray(1); })() }, words = [];
      for (const [k, props] of Object.entries(list)) { put({ ...whole, props }); const p = shot("park"); let m = 0; for (let i = 0; i < p.length; i += 4) m += p[i + 1]; m /= W * H; if (!(m > 25 && m < 200)) words.push(`${k}: brightness ${m}`); if (k === "off" && share(p, (put(whole), shot("park")), 0)) words.push("off a word: another picture"); }
      put({ ...whole, cover: { side: 256, pixels: new Uint8Array(9) } }); shot("park"); return words.join("; ");
    });
    await step("cells with everything leak nothing", () => { put(whole); shot("park"); const before = living(), was = JSON.stringify(look.stats()); for (let k = 0; k < 12; k++) { look.addCell("a", whole); look.addCell("b", { ...base, props: crowd, cover: whole.cover }); shot("park", { w: 32, h: 18 }); look.removeCell("b"); look.setModels(shapes()); } shot("park"); const now = living(), then = JSON.stringify(look.stats()); return now !== before ? `${before} became ${now}` : was !== then ? `${was} became ${then}` : ""; });
    await step("a cell taken in steps is seen when it is whole, and then the same as one taken at once", () => {
      put(whole); shot("park"); const full = shot("park"), want = JSON.stringify(look.stats());
      put(treeless); shot("park"); const before = shot("park"), lives = living();
      if (mean(full, before) < 1) return "the two cells look the same";
      /** Takes the cell in, a picture after every step or every third; what was given is written over after the first, as the engine does. */
      const take = (most, was = before) => {
        const c = { vertices: whole.vertices.slice(), indices: whole.indices.slice(), box: whole.box, props: whole.props.slice(), cover: { side: 256, pixels: whole.cover.pixels.slice() } }, steps = look.takeCell("a", c);
        for (let n = 0; ; n++) {
          if (steps.next().done) return n;
          if (!n) { c.vertices.fill(255); c.indices.fill(1e9); c.props.fill(255); c.cover.pixels.fill(255); }
          if (n >= most) return n;
          if (n < 3 || n % 3 === 0) { const off = mean(shot("park", { spare: 0.01 }), was); if (off > 0.02) throw new Error(`after step ${n} the picture has changed by ${off}`); }
        }
      };
      take(9); shot("park");
      if (living() !== lives) return `left off in the middle: ${lives} became ${living()}`;
      // The maps of the ground around the eye follow a little in each picture.
      const follow = (n, what) => {
        let off = 0, now = "", pictures = 0;
        do { off = mean(shot("park", { spare: 0.01 }), full); now = JSON.stringify(look.stats()); } while ((off > 0.02 || now !== want) && ++pictures < 200);
        notes[`steps of ${what}`] = `${n}, maps after ${pictures} pictures`;
        return off > 0.02 ? `${what}: ${off} away from the one taken at once` : now !== want ? `${what}: ${want} became ${now}` : n < 10 || pictures < 10 ? `${what}: only ${n} steps and ${pictures} pictures` : "";
      };
      const wrong = follow(take(Infinity), "a cell renewed");
      if (wrong) return wrong;
      // The usual case: none was here before.
      look.removeCell("a"); shot("park");
      return follow(take(Infinity, shot("park")), "a new cell");
    });
    await step("a removed cell frees its pictures", () => { const s = () => { const n = look.stats(); return [n.textureBytes, n.bufferBytes]; }; look.removeCell("a"); shot("park"); const a = s(), lived = living(); put(whole); shot("park"); const b = s(); look.removeCell("a"); shot("park"); const c = s(); return b[0] > a[0] && b[1] > a[1] && c.join() === a.join() && living() === lived ? "" : `${a}, ${b}, ${c}`; });
    await step("trees and water come back with the context", async () => { put(whole); const before = shot("park"), gone = wait("webglcontextlost"); ext.loseContext(); await gone; look.draw({ u: floats(views.park), width: W, height: H }); const here = wait("webglcontextrestored"); ext.restoreContext(); await here; const n = mean(shot("park"), before); return n < 0.5 ? "" : `off by ${n}`; });
    await step("a new renderer on the restored context", async () => { const before = shot("park"), gone = wait("webglcontextlost"), hold = (e) => { e.preventDefault(); look.dispose(); }; gl.canvas.addEventListener("webglcontextlost", hold, { once: true }); ext.loseContext(); await gone; const here = wait("webglcontextrestored"); ext.restoreContext(); await here; for (const s of Object.values(alive)) s.clear(); look = createLook(gl, { quality: "high" }); look.setModels(shapes()); look.setStars(floats(stars)); look.addCell("a", whole); const n = mean(shot("park"), before); return n < 0.5 ? "" : `off by ${n}`; });
    await step("models may come after the cell, or not at all", () => { const before = shot("park"); look.setModels([]); shot("park"); if (look.stats().wholeTrees) return "trees without a model"; look.setModels(shapes()); const n = mean(shot("park"), before); return n < 0.01 ? "" : `off by ${n}`; });
    await step("dispose leaves nothing", () => { look.dispose(); return /^[0 ]+$/.test(living()) ? "" : `left ${Object.keys(alive).join(" ")}: ${living()}`; });
    for (const quality of ["medium", "low"]) await step(`quality ${quality}`, () => { look = createLook(gl, { quality }); look.setModels(shapes()); look.setStars(floats(stars)); look.addCell("a", treeless); const a = shot("park"); look.addCell("a", whole); const s = share(shot("park"), a); look.dispose(); return s > 0.12 && /^[0 ]+$/.test(living()) ? "" : `${s}, ${living()}`; });
    return { bad, notes, ran };
  }, { cell: { v: b64(cell.vertices), i: b64(cell.indices), box: cell.box, props: b64(cell.props), cover: b64(cell.cover.pixels) }, models: models.map((m) => ({ kind: m.kind, v: b64(m.vertices), i: b64(m.indices) })), stars: b64(stars), clock, still, W, H,
    town: (() => { const t = town(); return { v: b64(t.vertices), i: b64(t.indices), box: t.box, crowd: b64(crowded(rand, t.box)) }; })(),
    views: { park: at(NATURE["park-day"]), parkDusk: at(NATURE["park-dusk"]), parkNight: at(NATURE["park-night"]), bank: at(NATURE["bank-day"]), bankDusk: at(NATURE["bank-dusk"]), bankNight: at(NATURE["bank-night"]), bird: at(NATURE["bird-day"]), down: at({ eye: [0, 0, 260], heading: 0, pitch: -1.5707, sunAlt: 0.9, sunAz: 3 }), feet: at({ eye: [0, 0, 6], heading: 0, pitch: -1.5707, sunAlt: 0.9, sunAz: 3 }), ...Object.fromEntries([[40, -20, 1.6], [80, 60, 4.8]].map(([x, y, heading], k) => [`meadow${k}`, at({ eye: [x, y, 1.75], heading, pitch: -0.22, sunAlt: 0.9, sunAz: 3 })])), signal: at(facing), signalNight: at({ ...facing, sunAlt: -0.5 }), street: at({ ...street, sunAz: 3.35, sunAlt: 0.85 }), streetNight: at({ ...street, sunAz: 5.9, sunAlt: -0.5 }), over: at({ eye: [-40, -290, 60], heading: 0.1, pitch: -0.3, sunAz: 4.2, sunAlt: 0.6 }), away: at({ eye: [0, 330, 10], heading: 0, pitch: 0.1, sunAz: 4.2, sunAlt: 0.6 }) } });
  await page.close(); const bad = [...got.bad, ...said.slice(0, 5)];
  console.log(`water, trees and signals: ${JSON.stringify(got.notes, (_, v) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v))}${bad.length ? `\n  FAILED ${bad.join("\n  FAILED ")}` : ` all ${got.ran} steps passed`}`);
  return bad.length;
}

async function main() {
  const args = process.argv.slice(2), names = args.filter((a) => !a.startsWith("--")), checks = args.includes("--checks"), W = args.includes("--small") ? 480 : 960, H = (W * 9) / 16;
  units(); await mkdir(out, { recursive: true });
  const wild = names.some((n) => n in NATURE) ? { cell: riverside({ Mesh, road, building, rand }), cars: traffic(-60), models: [...[0, 10].map(model), ...natureModels()] } : null;
  const real = names.some((n) => n.startsWith("real-")) ? await realPlace() : null, made = { cell: town(), cars: traffic(), models: [0, 10].map(model) }, stars = await starField(), b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");
  const photo = `data:image/jpeg;base64,${(await readFile(join(root, "tests-data/austin/naip_17_29948_53964@2x.jpg"))).toString("base64")}`;
  const server = await serve({ port: 0 }), browser = await launch(); let failed = 0;
  try {
    if (args.includes("--odd")) { failed += await odd(browser, server.port, made, stars, b64); if (!names.length && !args.includes("--nature")) return; }
    if (args.includes("--nature")) { failed += await nature(browser, server.port, stars, b64); if (!names.length) return; }
    const wanted = Object.entries({ ...SHOTS, ...REAL, ...NATURE }).filter(([n]) => (names.length ? names.includes(n) : ["day", "dusk", "night"].includes(n)));
    for (const [name, plan] of wanted) {
      const place = name.startsWith("real-") ? real : plan.place ? wild : made, shot = place.view ? place.view(plan) : plan, { cars } = place, cell = shot.short ? town(true) : shot.crowd ? { ...town(), props: crowded(rand, made.cell.box) } : place.cell, shapes = shot.crowd ? wild.models : place.models;
      const page = await browser.newPage({ viewport: { width: W, height: H } }), said = [];
      page.on("console", (m) => { if ((m.type() === "error" || m.type() === "warning") && !/GPU stall due to ReadPixels/.test(m.text())) said.push(m.text()); }); page.on("pageerror", (e) => said.push(String(e)));
      await page.route("**/look-test.html", (r) => r.fulfill({ contentType: "text/html", body: `<body style="margin:0"><canvas width=${W} height=${H}></canvas>` }));
      await page.goto(`http://127.0.0.1:${server.port}/look-test.html`);
      const got = await page.evaluate(async ({ cell, models, cars, stars, photo, u, turned, down, shot, W, H, checks }) => {
        const raw = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), gl = document.querySelector("canvas").getContext("webgl2", { antialias: false, alpha: false });
        if (shot.noFloat) { const real = gl.getExtension.bind(gl); gl.getExtension = (n) => (/color_buffer|multi_draw/.test(n) ? null : real(n)); }
        const t0 = performance.now(), { createLook } = await import("/look.js"); let back = null;
        const look = createLook(gl, { quality: shot.quality ?? "high", onRestored: (k) => { back = k; } }); gl.finish(); const built = performance.now() - t0;
        const mesh = { vertices: raw(cell.v), indices: new Uint32Array(raw(cell.i).buffer), box: cell.box, props: cell.props && raw(cell.props), cover: cell.cover && { side: 256, pixels: raw(cell.cover) } }, t1 = performance.now(); look.addCell("a", mesh); const added = performance.now() - t1;
        if (shot.aerial) { const i = new Image(); i.src = photo; await i.decode(); const c = new OffscreenCanvas(1024, 1024); c.getContext("2d").drawImage(i, 0, 0, 1024, 1024); look.setAerial("a", c); }
        look.setModels(models.map((m) => ({ kind: m.kind, vertices: raw(m.v), indices: new Uint32Array(raw(m.i).buffer) }))); look.setStars(new Float32Array(raw(stars).buffer));
        const frame = { u: new Float32Array(raw(u).buffer), movers: raw(cars.v), moverCount: cars.count, weather: shot.weather, detail: shot.detail, width: W, height: H }, px = new Uint8Array(W * H * 4);
        const take = () => { const t = performance.now(); look.draw(frame); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); return performance.now() - t; };
        const first = take(), again = take(), png = gl.canvas.toDataURL("image/png"), error = gl.getError(); let mean = 0; for (let i = 0; i < px.length; i += 4) mean += px[i] * 0.2126 + px[i + 1] * 0.7152 + px[i + 2] * 0.0722; mean /= W * H;
        const res = { built, added, first, again, png, error, mean, stats: { ...look.stats() }, lost: null };
        if (checks) {
          // Sparkle: turn the head by a quarter of a pixel; a filtered picture hardly changes.
          const still = px.slice(), kept = frame.u; frame.u = new Float32Array(raw(turned).buffer); take(); frame.u = kept; let jump = 0;
          for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i + 1] - still[i + 1]) > 40) jump++;
          res.sparkle = jump / (W * H); take();
          // The photo the right way round: a bare cell under a picture whose north-west quarter alone is red.
          const flat = new Float32Array(36), marks = new Int8Array(flat.buffer), quad = [[-100, -100], [100, -100], [100, 100], [-100, 100]];
          quad.forEach(([x, y], k) => { flat.set([x, y, 0, x, y], k * 9); marks.set([0, 0, 127, 0], k * 36 + 20); });
          const sheet = new OffscreenCanvas(256, 256), pen = sheet.getContext("2d"); pen.fillStyle = "#777"; pen.fillRect(0, 0, 256, 256); pen.fillStyle = "#c22"; pen.fillRect(0, 0, 128, 128);
          look.removeCell("a"); look.addCell("flat", { vertices: new Uint8Array(flat.buffer), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), box: [-100, -100, 100, 100] }); look.setAerial("flat", sheet);
          frame.u = new Float32Array(raw(down).buffer); frame.moverCount = 0; take(); frame.u = kept; frame.moverCount = cars.count;
          const red = (x, y) => { const k = (Math.round(y * H) * W + Math.round(x * W)) * 4; return px[k] - px[k + 1]; };   // rows from the bottom
          res.photo = { nw: red(0.4, 0.7), ne: red(0.6, 0.7), sw: red(0.4, 0.3), se: red(0.6, 0.3) };
          look.removeCell("flat"); look.addCell("a", mesh); if (shot.aerial) { const i = new Image(); i.src = photo; await i.decode(); look.setAerial("a", await createImageBitmap(i)); } take();
          const before = px.slice(), ext = gl.getExtension("WEBGL_lose_context"), wait = (n) => new Promise((ok) => gl.canvas.addEventListener(n, () => setTimeout(ok, 0), { once: true }));
          const gone = wait("webglcontextlost"); ext.loseContext(); await gone; look.draw(frame);
          const here = wait("webglcontextrestored"); ext.restoreContext(); await here; take();
          let diff = 0; for (let i = 0; i < px.length; i++) diff += Math.abs(px[i] - before[i]); res.lost = { keys: back, diff: diff / px.length, error: gl.getError() };
          // A second cell to the north, as the page has: b must stand while a goes.
          const north = mesh.vertices.slice(), nf = new Float32Array(north.buffer), nk = new Int8Array(north.buffer), size = mesh.box[3] - mesh.box[1];
          for (let k = 0; k < nf.length; k += 9) { nf[k + 1] += size; if (nk[k * 4 + 23] === 0 || nk[k * 4 + 23] === 4) nf[k + 4] += size; }
          const one = look.stats().drawCalls, all = look.stats().triangles; look.addCell("b", { vertices: north, indices: mesh.indices, box: [mesh.box[0], mesh.box[1] + size, mesh.box[2], mesh.box[3] + size] }); take();
          res.two = { one, calls: look.stats().drawCalls, grew: look.stats().triangles - all, png: gl.canvas.toDataURL("image/png") };
          look.removeCell("a"); take(); res.two.left = look.stats().triangles; look.removeCell("b"); take(); res.two.none = look.stats().triangles; res.two.error = gl.getError(); res.lost.empty = look.stats().drawCalls;
          // What the page does on a loss: throw this renderer away, make a new one on the same context.
          look.addCell("a", mesh); if (shot.aerial) { const i = new Image(); i.src = photo; await i.decode(); look.setAerial("a", await createImageBitmap(i)); } take(); const last = px.slice();
          const gone2 = wait("webglcontextlost"), onLost = (e) => { e.preventDefault(); look.dispose(); }; gl.canvas.addEventListener("webglcontextlost", onLost); ext.loseContext(); await gone2;
          const here2 = wait("webglcontextrestored"); ext.restoreContext(); await here2;
          const next = createLook(gl, { quality: shot.quality ?? "high" }); next.setModels(models.map((m) => ({ kind: m.kind, vertices: raw(m.v), indices: new Uint32Array(raw(m.i).buffer) }))); next.setStars(new Float32Array(raw(stars).buffer)); next.addCell("a", mesh);
          if (shot.aerial) { const i = new Image(); i.src = photo; await i.decode(); next.setAerial("a", await createImageBitmap(i)); }
          next.draw(frame); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); let off = 0; for (let i = 0; i < px.length; i++) off += Math.abs(px[i] - last[i]); res.lost.again = off / px.length;
          next.dispose(); next.dispose(); res.lost.end = gl.getError();
        }
        return res;
      }, { cell: { v: b64(cell.vertices), i: b64(cell.indices), box: cell.box, props: cell.props && b64(cell.props), cover: cell.cover && !shot.bare ? b64(cell.cover.pixels) : null }, models: shapes.map((m) => ({ kind: m.kind, v: b64(m.vertices), i: b64(m.indices) })), cars: { v: b64(cars.bytes), count: cars.count }, stars: b64(stars), photo, u: b64(uniforms(shot)), turned: b64(uniforms({ ...shot, heading: shot.heading + (shot.fov ?? 1.05) / H / 4 })), down: b64(uniforms({ ...shot, eye: [0, 0, 260], heading: 0, pitch: -1.5707, fov: 1.05, sunAlt: 0.9, sunAz: 3 })), shot, W, H, checks });
      await writeFile(join(out, `${name}.png`), Buffer.from(got.png.split(",")[1], "base64"));
      const s = got.stats, bad = [];
      if (got.error) bad.push(`gl error ${got.error}`); if (said.length) bad.push(said.slice(0, 5).join(" | "));
      if (got.two) {
        await writeFile(join(out, `${name}-two.png`), Buffer.from(got.two.png.split(",")[1], "base64")); delete got.two.png;
        if (got.two.calls > 44 || got.two.calls > got.two.one + 2 || got.two.grew < 0 || got.two.left >= s.triangles + got.two.grew || got.two.none > got.two.left || got.two.error) bad.push(`two cells: ${JSON.stringify(got.two)}`);
      }
      if (s.drawCalls > 42) bad.push(`${s.drawCalls} draw calls`); if (got.mean < 18 || got.mean > 200) bad.push(`mean brightness ${got.mean}`);
      if (shot.noFloat === s.floatTarget) bad.push("float target choice is wrong");
      if (got.lost && (got.lost.error || got.lost.end || got.lost.diff > 1 || got.lost.again > 1 || got.lost.keys?.[0] !== "a")) bad.push(`context loss: ${JSON.stringify(got.lost)}`);
      if (got.photo && !(got.photo.nw > 20 && Math.max(got.photo.ne, got.photo.sw, got.photo.se) < got.photo.nw / 2)) bad.push(`photo is turned: ${JSON.stringify(got.photo)}`);
      if (got.sparkle > 0.01) bad.push(`${(got.sparkle * 100).toFixed(2)}% of pixels jump at a quarter-pixel turn`);
      console.log(`${name}: build ${got.built.toFixed(0)} ms, add cell ${got.added.toFixed(0)} ms, frame ${got.first.toFixed(0)}/${got.again.toFixed(0)} ms, mean ${got.mean.toFixed(1)}, ${JSON.stringify(s)}${got.lost ? ` lost ${JSON.stringify(got.lost)}, two ${JSON.stringify(got.two)}, photo ${JSON.stringify(got.photo)}, sparkle ${(got.sparkle * 100).toFixed(3)}%` : ""}${bad.length ? `  FAILED ${bad.join("; ")}` : ""}`);
      if (bad.length) failed++; await page.close();
    }
  } finally { await browser.close(); server.close(); if (failed) { console.log(`${failed} failed`); process.exitCode = 1; } }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
