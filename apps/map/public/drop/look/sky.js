// The air: Rayleigh, Mie and ozone, one scattering plus a small isotropic share for the rest.
// Worked out on the processor a few rows a frame, so the picture, the ambient light and the sun colour
// come from the same numbers and no float render target is needed.
const RG = 6360, RT = 6460;                       // km
const RAY = [5.802e-3, 13.558e-3, 33.1e-3];       // per km at the ground
const OZONE = [0.65e-3, 1.881e-3, 0.085e-3];
const HR = 8, HM = 1.2, G = 0.78;
export const SKY_W = 96, SKY_H = 64;
const TW = 96, TH = 24;
const SUN = [21, 20.4, 19.6];                     // sunlight above the air, renderer units

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
export function half(v) {
  f32[0] = v;
  const x = u32[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112;
  if (e <= 0) return s;
  if (e >= 31) return s | 0x7bff;
  return s | (e << 10) | ((x >>> 13) & 1023);
}

export function createSky() {
  const table = new Float32Array(TW * TH * 3), lut = new Float32Array(SKY_W * SKY_H * 3);
  const pixels = new Uint16Array(SKY_W * SKY_H * 4);
  const work = new Float32Array(3), T = new Float32Array(3), Ts = new Float32Array(3), out = new Float32Array(3);
  let mie = -1, sinAlt = 2, row = SKY_H, dirty = false;

  // Bruneton's spacing: fine near the horizon.
  const muAt = (i) => Math.tan(((2 * i) / (TW - 1) - 1 + 0.26) * 1.1) / Math.tan(1.26 * 1.1);
  const muIndex = (mu) => 0.5 * (Math.atan(Math.max(mu, -0.1975) * Math.tan(1.26 * 1.1)) / 1.1 + 0.74) * (TW - 1);

  function bakeTable() {
    for (let j = 0; j < TH; j++) for (let i = 0; i < TW; i++) {
      const h = 100 * (j / (TH - 1)) ** 2 + 0.001, r = RG + h, mu = muAt(i);
      const at = (j * TW + i) * 3, ground = mu < 0 && r * r * (mu * mu - 1) + RG * RG > 0;
      if (ground) { table[at] = table[at + 1] = table[at + 2] = 0; continue; }
      const end = -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + RT * RT));
      let a = 0, b = 0, c = 0, n = 32;
      for (let k = 0; k < n; k++) {
        const s0 = end * (k / n) ** 2, s1 = end * ((k + 1) / n) ** 2, s = 0.5 * (s0 + s1);
        const z = Math.sqrt(r * r + s * s + 2 * r * mu * s) - RG;
        a += Math.exp(-z / HR) * (s1 - s0); b += Math.exp(-z / HM) * (s1 - s0);
        c += Math.max(0, 1 - Math.abs(z - 25) / 15) * (s1 - s0);
      }
      for (let k = 0; k < 3; k++) table[at + k] = Math.exp(-(RAY[k] * a + mie * 1.11 * b + OZONE[k] * c));
    }
  }
  function through(h, mu, to) {
    const x = Math.min(TW - 1.001, Math.max(0, muIndex(mu))), y = Math.min(TH - 1.001, Math.sqrt(Math.max(0, h) / 100) * (TH - 1));
    const i = x | 0, j = y | 0, u = x - i, v = y - j, p = (j * TW + i) * 3;
    for (let k = 0; k < 3; k++) to[k] = (table[p + k] * (1 - u) + table[p + 3 + k] * u) * (1 - v) + (table[p + TW * 3 + k] * (1 - u) + table[p + TW * 3 + 3 + k] * u) * v;
  }

  // Radiance towards elevation `el`, `az` away from the sun.
  function radiance(el, az, sa, to) {
    const ca = Math.sqrt(1 - sa * sa), mu = Math.sin(el), c = Math.cos(el), r = RG + 0.05;
    const nu = c * ca * Math.cos(az) + mu * sa;
    const pr = 0.0596831 * (1 + nu * nu);
    const pm = 0.1193662 * (1 - G * G) * (1 + nu * nu) / ((2 + G * G) * (1 + G * G - 2 * G * nu) ** 1.5);
    const end = Math.min(400, -r * mu + Math.sqrt(r * r * (mu * mu - 1) + RT * RT));
    T.fill(1); to.fill(0);
    for (let k = 0, n = 22; k < n; k++) {
      const s0 = end * (k / n) ** 2, s1 = end * ((k + 1) / n) ** 2, s = 0.5 * (s0 + s1), d = s1 - s0;
      const q = Math.sqrt(r * r + s * s + 2 * r * mu * s), z = q - RG;
      const ms = (r * sa + s * nu) / q, dr = Math.exp(-z / HR), dm = Math.exp(-z / HM), oz = Math.max(0, 1 - Math.abs(z - 25) / 15);
      // Along the look, part of what is scattered away is scattered back in, so only a share of it is lost (`ext`).
      through(z, ms, Ts);
      through(z + 12, ms, work);                  // light arriving after more than one bounce comes from higher up
      for (let i = 0; i < 3; i++) {
        const sr = RAY[i] * dr, sm = mie * dm, ext = sr * 0.66 + sm * 0.7 + OZONE[i] * oz, step = Math.exp(-ext * d);
        const source = (sr * pr + sm * pm) * Ts[i] + (sr + sm) * 0.062 * work[i];
        to[i] += T[i] * source * SUN[i] * (ext > 1e-9 ? (1 - step) / ext : d);
        T[i] *= step;
      }
    }
  }
  const elevation = (j) => { const v = (2 * (j + 0.5)) / SKY_H - 1; return Math.sign(v) * v * v * Math.PI / 2; };

  return {
    pixels,
    /** Recomputes what the new sun height needs; returns true when `pixels` changed. */
    update(sa, visibility, all) {
      const m = 0.011 * Math.min(6, Math.max(0.6, 16000 / visibility));
      sa = Math.min(1, Math.max(-1, sa));         // a rounded unit vector can be a hair too long
      if (Math.abs(m - mie) > 0.001) { mie = m; bakeTable(); sinAlt = 2; }
      const jump = Math.abs(sa - sinAlt);
      // A jump in the light or the haze starts over, even with rows half done; the old rows would not match.
      if (jump > 0.02 || (jump > 0.0008 && row >= SKY_H)) { row = SKY_H / 2; if (jump > 0.02) all = true; sinAlt = sa; }
      if (row >= SKY_H) return false;
      const stop = all ? SKY_H : Math.min(SKY_H, row + 2);
      for (; row < stop; row++) {
        for (let i = 0; i < SKY_W; i++) {
          radiance(elevation(row), (i / (SKY_W - 1)) * Math.PI, sinAlt, out);
          const p = (row * SKY_W + i) * 3; lut[p] = out[0]; lut[p + 1] = out[1]; lut[p + 2] = out[2];
        }
      }
      if (row < SKY_H) return false;
      for (let j = 0; j < SKY_H / 2; j++) for (let i = 0; i < SKY_W; i++) for (let k = 0; k < 3; k++)
        lut[(j * SKY_W + i) * 3 + k] = lut[((SKY_H / 2) * SKY_W + i) * 3 + k];
      for (let i = 0, n = SKY_W * SKY_H; i < n; i++) {
        for (let k = 0; k < 3; k++) pixels[i * 4 + k] = half(lut[i * 3 + k]);
        pixels[i * 4 + 3] = 0x3c00;
      }
      dirty = true;
      return true;
    },
    /** Sunlight reaching the ground. */
    sunlight(sa, to) {
      through(0.05, sa, to);
      const disc = Math.min(1, Math.max(0, (sa + 0.006) / 0.014));
      for (let k = 0; k < 3; k++) to[k] *= SUN[k] * disc;
    },
    /** Light from the sky on faces towards +x -x +y -y +z -z, sun at (sx, sy) on the ground plane. */
    ambient(sx, sy, to) {
      if (!dirty) return false;
      dirty = false;
      to.fill(0);
      const az0 = Math.atan2(sy, sx), NA = 24, NE = 8;
      for (let e = 0; e < NE; e++) for (let a = 0; a < NA; a++) {
        const el = ((e + 0.5) / NE) * Math.PI / 2, da = ((a + 0.5) / NA) * 2 * Math.PI, c = Math.cos(el);
        const d = da > Math.PI ? 2 * Math.PI - da : da;
        const i = Math.round((d / Math.PI) * (SKY_W - 1)), j = Math.min(SKY_H - 1, ((0.5 + 0.5 * Math.sqrt(el / (Math.PI / 2))) * SKY_H) | 0);
        const w = c * (Math.PI / 2 / NE) * (2 * Math.PI / NA), p = (j * SKY_W + i) * 3;
        const x = Math.cos(az0 + da) * c, y = Math.sin(az0 + da) * c, z = Math.sin(el);
        for (let k = 0; k < 3; k++) {
          const l = lut[p + k] * w;
          to[(x > 0 ? 0 : 1) * 3 + k] += l * Math.abs(x); to[(y > 0 ? 2 : 3) * 3 + k] += l * Math.abs(y); to[12 + k] += l * z;
        }
      }
      return true;
    },
  };
}
