// Small pictures of the surroundings, seen from above, that every surface shader reads: roof heights and lamp light.
// Also the one noise picture that all grain, dirt and clouds are made of.
import { GRID } from "./mesh.js";
export const CITY = 512, LAMPS = 128, LAMP_M = 2.5, NOISE = 256, LAMP_HEIGHT = 8.4;

/** R roof height, G mean roof height around, B how built-up within a few metres; heights as sqrt(m / 500). */
export function createCityMap() {
  const n = CITY * CITY, pixels = new Uint8Array(n * 4), z = new Float32Array(n), a = new Float32Array(n), b = new Float32Array(n);
  const root = new Uint8Array(5001);
  for (let i = 0; i <= 5000; i++) root[i] = Math.round(255 * Math.sqrt(i / 5000));
  const blur = (from, to, r) => {                 // box blur of the rows, turned on its side: twice gives both ways
    const k = 1 / (2 * r + 1);
    for (let j = 0; j < CITY; j++) {
      let sum = 0; const p = j * CITY;
      for (let i = 0; i <= r; i++) sum += from[p + i];
      for (let i = 0; i < CITY; i++) {
        to[i * CITY + j] = sum * k;
        if (i + r + 1 < CITY) sum += from[p + i + r + 1];
        if (i - r >= 0) sum -= from[p + i - r];
      }
    }
  };
  const map = {
    pixels, x: 0, y: 0,
    /** In steps. `pixels`, `x` and `y` change together, in the last one. */
    *build(ex, ey, cells) {
      const gx = Math.round(ex / GRID / 16) * 16 - CITY / 2, gy = Math.round(ey / GRID / 16) * 16 - CITY / 2;
      z.fill(0);
      for (const { roof: r } of cells) {
        const i0 = Math.max(0, r.x - gx), i1 = Math.min(CITY, r.x + r.w - gx);
        yield;
        for (let j = Math.max(0, r.y - gy), e = Math.min(CITY, r.y + r.h - gy); j < e; j++) for (let i = i0; i < i1; i++) {
          const v = r.z[(j + gy - r.y) * r.w + i + gx - r.x]; if (v > z[j * CITY + i]) z[j * CITY + i] = v;
        }
      }
      for (const [from, to, r] of [[z, a, 6], [a, b, 6], [b, a, 4], [a, b, 4]]) { yield; blur(from, to, r); }
      yield; blur(z, a, 1);                       // rounds the stair steps off distant shadow edges; read turned, so swap
      for (let j = 0; j < CITY; j++) {
        if (j % 128 === 0) yield;
        for (let i = 0; i < CITY; i++) { let s = 0; for (let k = -1; k <= 1; k++) s += a[i * CITY + Math.min(CITY - 1, Math.max(0, j + k))]; pixels[(j * CITY + i) * 4] = root[Math.min(5000, (s / 3) | 0)]; }
      }
      yield; for (let i = 0; i < n; i++) { pixels[i * 4 + 1] = root[Math.min(5000, Math.max(0, b[i] | 0))]; z[i] = z[i] > 0 ? 255 : 0; }
      yield; blur(z, a, 1);
      yield; blur(a, b, 1);
      yield; for (let i = 0; i < n; i++) { pixels[i * 4 + 2] = b[i]; pixels[i * 4 + 3] = 255; }
      map.x = gx * GRID; map.y = gy * GRID;
    },
  };
  return map;
}

const ARM = [0, 1.9];
/** RG where the light comes from, B how much. */
export function createLampMap() {
  const n = LAMPS * LAMPS, pixels = new Uint8Array(n * 4), e = new Float32Array(n * 3);
  const map = {
    pixels, x: 0, y: 0,
    /** In steps, as above. */
    *build(ex, ey, cells, arm = ARM) {
      const size = LAMPS * LAMP_M, x = Math.round(ex / LAMP_M) * LAMP_M - size / 2, y = Math.round(ey / LAMP_M) * LAMP_M - size / 2; let lit = 0; e.fill(0);
      for (const { lamps, mapped } of cells) for (let l = 0; l < lamps.length; l += 4) {
        // The light hangs over the road at the end of its arm; where, on a mapped lamp, its model says.
        const [ax, ay] = mapped ? arm : ARM, sn = Math.sin(lamps[l + 3]), cs = Math.cos(lamps[l + 3]);
        const lx = (lamps[l] + ax * cs + ay * sn - x) / LAMP_M - 0.5, ly = (lamps[l + 1] + ay * cs - ax * sn - y) / LAMP_M - 0.5, r = 10;
        if (lx < -r || ly < -r || lx > LAMPS + r || ly > LAMPS + r) continue;
        if (++lit % 100 === 0) yield;
        for (let j = Math.max(0, Math.ceil(ly - r)); j < Math.min(LAMPS, ly + r); j++) for (let i = Math.max(0, Math.ceil(lx - r)); i < Math.min(LAMPS, lx + r); i++) {
          const dx = (lx - i) * LAMP_M, dy = (ly - j) * LAMP_M, d2 = dx * dx + dy * dy, H = LAMP_HEIGHT, edge = Math.max(0, 1 - d2 / (r * r * LAMP_M * LAMP_M));
          const w = edge * edge * (H * H) / (d2 + H * H), p = (j * LAMPS + i) * 3;
          e[p] += w; e[p + 1] += w * dx; e[p + 2] += w * dy;
        }
      }
      yield;
      for (let i = 0; i < n; i++) {
        const w = e[i * 3], k = w > 0 ? 1 / w / 25 : 0;
        pixels[i * 4] = 127.5 + 127.5 * Math.max(-1, Math.min(1, e[i * 3 + 1] * k)); pixels[i * 4 + 1] = 127.5 + 127.5 * Math.max(-1, Math.min(1, e[i * 3 + 2] * k));
        pixels[i * 4 + 2] = Math.min(255, w * 170); pixels[i * 4 + 3] = 255;
      }
      map.x = x; map.y = y;
    },
  };
  return map;
}

/** Tiling noise: R soft cloud, G finer cloud, B grain, A cell edges (for cracks). */
export function noisePixels() {
  const N = NOISE, out = new Uint8Array(N * N * 4);
  const rnd = (x, y, s) => { let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1274126177)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); h = Math.imul(h ^ (h >>> 16), 2246822519); return ((h ^ (h >>> 15)) >>> 0) / 4294967296; };
  const value = (x, y, p, s) => {
    const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v), i1 = (i + 1) % p, j1 = (j + 1) % p;
    return (rnd(i, j, s) * (1 - a) + rnd(i1, j, s) * a) * (1 - b) + (rnd(i, j1, s) * (1 - a) + rnd(i1, j1, s) * a) * b;
  };
  const fbm = (x, y, p, oct, s) => { let sum = 0, w = 0.5, all = 0; for (let o = 0; o < oct; o++, p *= 2, w *= 0.5) { sum += w * value((x * p) % p, (y * p) % p, p, s + o); all += w; } return sum / all; };
  const C = 9;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = i / N, y = j / N, p = (j * N + i) * 4;
    out[p] = 255 * Math.min(1, Math.max(0, (fbm(x, y, 4, 6, 1) - 0.5) * 1.7 + 0.5));
    out[p + 1] = 255 * Math.min(1, Math.max(0, (fbm(x, y, 16, 4, 20) - 0.5) * 1.6 + 0.5));
    out[p + 2] = 255 * (0.55 * rnd(i, j, 40) + 0.45 * value(x * 128, y * 128, 128, 41));
    let d1 = 9, d2 = 9;
    const wx = x * C + 0.5 * (fbm(x, y, 8, 3, 60) - 0.5), wy = y * C + 0.5 * (fbm(x, y, 8, 3, 70) - 0.5), ci = Math.floor(wx), cj = Math.floor(wy);
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const gi = ci + a, gj = cj + b, mi = ((gi % C) + C) % C, mj = ((gj % C) + C) % C;
      const d = Math.hypot(gi + rnd(mi, mj, 80) - wx, gj + rnd(mi, mj, 81) - wy);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    out[p + 3] = 255 * Math.min(1, (d2 - d1) * 2.2);
  }
  return out;
}
