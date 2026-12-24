// A made-up riverside for tools/look-test.mjs: water, park, wood, beach, street trees, signals and mapped lamps, in the layouts of
// CELL3.md (engine ABI 2). Nothing here is a real place. `kit` is the street maker of look-test.mjs: { Mesh, road, building, rand }.
export const BOX = [-512, -512, 512, 512];
const river = (y) => 58 + 34 * Math.sin(y / 120) + 12 * Math.sin(y / 47 + 1), HALF = 30, WET = -1.6;
/** Signed metres to the shore: above 0 on land. */
export const shore = (x, y) => { const slope = 34 / 120 * Math.cos(y / 120) + 12 / 47 * Math.cos(y / 47 + 1); return (Math.abs(x - river(y)) - HALF) / Math.hypot(1, slope); };
const land = (x, y) => { const d = shore(x, y); return d > 7 ? 0 : d > 0 ? WET * (1 - d / 7) ** 1.3 : WET - Math.min(3, -d * 0.4) - 0.05; };
const STREET = -60, CROSS = 40;

/** Trees, signal and lamp in the engine's model layout: trees of height 1 and crown radius 1, the others in metres. */
export function natureModel(kind) {
  const v = [], idx = [], LEAF = [58, 82, 40, 30], BARK = [98, 80, 62, 20];
  const push = (p, n, c) => { const l = Math.hypot(...n) || 1; v.push({ p, n: n.map((q) => q / l), c }); return v.length - 1; };
  // A surface of rings [height, radius] about (cx, cy); normals lean by the profile.
  const turned = (rings, sides, c, cx = 0, cy = 0, bump = 0, ratio = 1) => {
    const at = rings.map(([z, r], k) => Array.from({ length: sides }, (_, s) => { const a = s / sides * 2 * Math.PI + k * 0.4, q = r * (1 + bump * Math.sin(s * 5.1 + k * 3.7)), [z0, r0] = rings[Math.max(0, k - 1)], [z1, r1] = rings[Math.min(rings.length - 1, k + 1)]; return push([cx + Math.cos(a) * q, cy + Math.sin(a) * q, z], [Math.cos(a) * (z1 - z0) * ratio, Math.sin(a) * (z1 - z0) * ratio, r0 - r1], c); }));
    for (let k = 0; k + 1 < at.length; k++) for (let s = 0; s < sides; s++) { const t = (s + 1) % sides; idx.push(at[k][s], at[k][t], at[k + 1][t], at[k][s], at[k + 1][t], at[k + 1][s]); }
  };
  const box = (x0, y0, z0, x1, y1, z1, c) => { for (const [a, n] of [[[[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]], [[[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], [0, 1, 0]], [[[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], [-1, 0, 0]], [[[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]], [[[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]], [[[x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]], [0, 0, -1]]]) { const b = a.map((p) => push(p, n, c)); idx.push(b[0], b[1], b[2], b[0], b[2], b[3]); } };
  if (kind === 30) { turned([[0, 0.07], [0.2, 0.05], [0.5, 0.03]], 6, BARK); turned([[0.24, 0.02], [0.30, 0.55], [0.46, 0.95], [0.64, 0.98], [0.82, 0.70], [0.95, 0.32], [1, 0.02]], 9, LEAF, 0, 0, 0.09, 2.3); }
  else if (kind === 31) { turned([[0, 0.08], [0.2, 0.06]], 6, BARK); for (const [z, r, h] of [[0.12, 1, 0.34], [0.34, 0.76, 0.32], [0.56, 0.5, 0.28], [0.76, 0.28, 0.24]]) turned([[z, r], [z + h, 0.02]], 9, [38, 62, 40, 30], 0, 0, 0.06, 3.2); }
  else if (kind === 32) {
    turned([[0, 0.09], [0.1, 0.07], [0.86, 0.05]], 6, BARK);
    for (let k = 0; k < 11; k++) { const a = k / 11 * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a), arc = [[0.02, 0.86, 0.05], [0.4, 0.98, 0.13], [0.75, 0.94, 0.12], [1, 0.8, 0.02]].map(([r, z, w]) => [-1, 1].map((q) => push([c * r - s * w * q, s * r + c * w * q, z - (k % 3) * 0.03 * r], [c * 0.3, s * 0.3, 1], [66, 92, 44, 30]))); for (let q = 0; q < 3; q++) idx.push(arc[q][0], arc[q][1], arc[q + 1][1], arc[q][0], arc[q + 1][1], arc[q + 1][0]); }
  } else if (kind === 40) {                       // a post at the right kerb, its arm to the left over the road, lamps towards -y, the drivers coming up
    const dark = [46, 50, 48, 50]; turned([[0, 0.09], [5.6, 0.07]], 7, [92, 96, 96, 50]); box(-3.6, -0.05, 5.4, 0.05, 0.05, 5.52, [92, 96, 96, 50]);
    for (const [x, z0] of [[-3.4, 4.6], [0, 2.7]]) { box(x - 0.17, -0.32, z0, x + 0.17, -0.08, z0 + 1.02, dark); [82, 81, 80].forEach((code, k) => { const z = z0 + 0.2 + k * 0.31, hub = push([x, -0.345, z], [0, -1, 0], [255, 255, 255, code]), rim = Array.from({ length: 10 }, (_, s) => push([x + 0.115 * Math.cos(s * 0.628), -0.335, z + 0.115 * Math.sin(s * 0.628)], [0, -1, 0], [255, 255, 255, code])); rim.forEach((q, s) => idx.push(hub, q, rim[(s + 1) % 10])); }); }
  } else if (kind === 41) { turned([[0, 0.1], [0.4, 0.07], [7.6, 0.05]], 7, [70, 74, 76, 50]); box(-0.04, 0, 7.5, 0.04, 1.5, 7.6, [70, 74, 76, 50]); box(-0.14, 1.2, 7.46, 0.14, 1.85, 7.6, [70, 74, 76, 50]); box(-0.11, 1.25, 7.42, 0.11, 1.8, 7.45, [255, 240, 210, 100]); }
  const buf = new ArrayBuffer(v.length * 28), f = new Float32Array(buf), i8 = new Int8Array(buf), u8 = new Uint8Array(buf);
  v.forEach((q, k) => { f.set(q.p, k * 7); for (let c = 0; c < 3; c++) i8[k * 28 + 12 + c] = Math.round(q.n[c] * 127); u8.set(q.c, k * 28 + 16); });
  return { kind, vertices: u8, indices: new Uint32Array(idx) };
}
export const natureModels = () => [30, 31, 32, 40, 41].map(natureModel);

/** Rows of [x, y, z, heading, high, kind, [r, g, b, a], wide] as the engine's 32-byte props. */
export function propBytes(rows) {
  const u8 = new Uint8Array(rows.length * 32), f = new Float32Array(u8.buffer);
  rows.forEach((q, i) => { f.set(q.slice(0, 6), i * 8); u8.set(q[6], i * 32 + 24); f[i * 8 + 7] = q[7]; });
  return u8;
}
const GREENS = [[72, 92, 46], [84, 100, 48], [62, 84, 44], [96, 104, 52], [70, 88, 56]];
const tree = (x, y, z, kind, r) => { const high = kind === 31 ? 9 + r() * 10 : kind === 32 ? 8 + r() * 6 : 7 + r() * 9, g = kind === 31 ? [44, 66, 44] : GREENS[(r() * 5) | 0]; return [x, y, z, r() * 6.28, high, kind, [...g, 255], kind === 31 ? high * (0.17 + 0.06 * r()) : kind === 32 ? 2 + r() * 0.8 : high * (0.27 + 0.1 * r())]; };
const inWood = (x, y) => Math.hypot((x + 8) / 34, (y - 125) / 62) < 1 || Math.hypot((x - 175) / 50, (y + 40) / 90) < 1;
const onBeach = (x, y) => shore(x, y) < 13 && shore(x, y) > 0 && y > -95 && y < -35 && x < river(y);
const pathAt = (x, y) => y < 28 && y > -260 && (Math.abs(x - (river(y) - HALF - 17)) < 1.8 || Math.abs(y + 60 - 0.25 * x) < 1.7 && x < 12 && x > STREET);
const grassAt = (x, y) => shore(x, y) > 0 && (x > STREET + 11 && x < river(y) && !(Math.abs(y - CROSS) < 10) || x > river(y) && x < 235 || Math.abs(x - STREET) > 9.5 && Math.abs(x - STREET) < 10.8);

/** The whole cell: { vertices, indices, box, props, cover, shoreAt }. */
export function riverside({ Mesh, road, building, rand }) {
  const m = new Mesh(), r = rand(23), flat = (x, y, z, kind = 0, data = [0, 0, 0, 0]) => m.vertex([x, y, z], [x, y], [0, 0, 1], kind, data);
  const xs = []; for (let x = -512; x < 512; x += x > -20 && x < 150 ? 4 : 16) xs.push(x); xs.push(512);
  for (let y = -512; y < 512; y += 8) for (let i = 0; i + 1 < xs.length; i++) { const q = [[xs[i], y], [xs[i + 1], y], [xs[i + 1], y + 8], [xs[i], y + 8]]; if (q.every(([a, b]) => shore(a, b) < -9)) continue; m.quad(...q.map(([a, b]) => flat(a, b, land(a, b) - 0.02))); }
  const across = [-30, -28.5, -26, -22, -15, -7, 0, 7, 15, 22, 26, 28.5, 30];
  for (let y = -512; y < 512; y += 8) for (let i = 0; i + 1 < across.length; i++) m.quad(...[[i, y], [i + 1, y], [i + 1, y + 8], [i, y + 8]].map(([k, b]) => { const x = river(b) + across[k]; return flat(x, b, WET, 6, [Math.round(Math.max(0, -shore(x, b)) * 10), 0, 0, 0]); }));
  road(m, [STREET, -512], [STREET, 512], 7.2, 1, 0, [[CROSS + 512, 6.8], [512 - 200, 5]]); road(m, [-512, CROSS], [STREET + 40, CROSS], 6.8, 2, 0, [[512 + STREET, 7.2]]); road(m, [-512, -200], [STREET, -200], 5, 3, 0, [[512 + STREET, 7.2]]);
  for (const [x0, x1] of [[-118, -72], [-172, -124], [250, 300]]) for (let y = -480; y < 480;) { const d = 14 + r() * 20; if (x0 > 0 || Math.abs(y + d / 2 - CROSS) > d / 2 + 10 && Math.abs(y + d / 2 + 200) > d / 2 + 9) building(m, x0, y, x1, y + d - 0.02, r() < 0.5 ? 7 + r() * 9 : 16 + r() * 34, (r() * 65535) | 0); y += d + (r() < 0.25 ? 6 : 0); }
  const rows = [], put = (x, y, kind) => { if (shore(x, y) > 1.5) rows.push(tree(x, y, land(x, y) - 0.05, kind, r)); };
  for (let y = -500; y < 500; y += 11) if (Math.abs(y - CROSS) > 16 && Math.abs(y + 200) > 14) { put(STREET + 10.2, y + r(), 30); if (r() < 0.8) put(STREET - 10.2, y + 4 + r(), 30); }
  for (let k = 0; k < 900; k++) { const x = -60 + r() * 290, y = -330 + r() * 640; if (inWood(x, y)) put(x, y, r() < 0.35 ? 31 : 30); }
  for (let k = 0; k < 150; k++) { const x = STREET + 16 + r() * 260, y = -330 + r() * 640; if (grassAt(x, y) && !inWood(x, y) && !onBeach(x, y) && !pathAt(x, y) && !pathAt(x + 2, y) && !pathAt(x - 2, y)) put(x, y, r() < 0.12 ? 31 : 30); }
  for (let y = -92; y < -36; y += 9) put(river(y) - HALF - 13.5, y, 32);
  const signals = [[STREET + 8.4, CROSS - 9, 0, 0], [STREET - 8.4, CROSS + 9, Math.PI, 0], [STREET + 9, CROSS + 8.4, -Math.PI / 2, 1], [STREET - 9, CROSS - 8.4, Math.PI / 2, 1]].map(([x, y, h, group]) => [x, y, 0.18, h, 1, 40, [group, 0, 0, 0], 1]);
  const lamps = []; for (let y = -490; y < 490; y += 32) if (Math.abs(y - CROSS) > 14 && Math.abs(y + 200) > 12) lamps.push([STREET + 8.3, y + 5, 0.18, -Math.PI / 2, 1, 41, [0, 0, 0, 0], 1], [STREET - 8.3, y + 21, 0.18, Math.PI / 2, 1, 41, [0, 0, 0, 0], 1]);
  for (let y = -250; y < 20; y += 27) { const x = river(y) - HALF - 14.5; lamps.push([x, y, land(x, y), -Math.PI / 2, 1, 41, [0, 0, 0, 0], 1]); }
  const side = 256, pixels = new Uint8Array(side * side * 4), N = 3;
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) { const at = [0, 0, 0, 0]; for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) { const x = BOX[0] + (i + (a + 0.5) / N) * 4, y = BOX[3] - (j + (b + 0.5) / N) * 4; if (pathAt(x, y)) at[3]++; else if (onBeach(x, y)) at[2]++; else if (shore(x, y) > 0 && inWood(x, y)) at[1]++; else if (grassAt(x, y)) at[0]++; } at.forEach((n, c) => { pixels[(j * side + i) * 4 + c] = n / (N * N) * 255; }); }
  return { ...m.bytes(), box: BOX, props: propBytes([...rows, ...signals, ...lamps]), cover: { side, pixels }, trees: rows.length, signals: signals.length, lamps: lamps.length };
}
/** 3,500 trees, 120 signals and 260 lamps spread over a cell: the most the contract sends. */
export function crowded(rand, box = BOX, n = 3500) {
  const r = rand(77), rows = [], at = () => [box[0] + 4 + r() * (box[2] - box[0] - 8), box[1] + 4 + r() * (box[3] - box[1] - 8)];
  for (let k = 0; k < n; k++) { const [x, y] = at(); rows.push(tree(x, y, 0, k % 9 === 0 ? 31 : k % 31 === 0 ? 32 : 30, r)); }
  for (let k = 0; k < 120; k++) { const [x, y] = at(); rows.push([x, y, 0, r() * 6, 1, 40, [k & 1, 0, 0, 0], 1]); } for (let k = 0; k < 260; k++) { const [x, y] = at(); rows.push([x, y, 0, r() * 6, 1, 41, [0, 0, 0, 0], 1]); }
  return propBytes(rows);
}

const fair = { cloud: 0.25, wet: 0, visibilityM: 16000, wind: 4 }, wet = { cloud: 0.95, wet: 1, visibilityM: 5000, wind: 6 };
const park = { eye: [-22, -128, 1.75], heading: 0.42, pitch: 0.02 }, bank = { eye: [24, -20, 1.0], heading: 0.75, pitch: -0.06 }, trees = { eye: [-51.2, -30, 1.95], heading: -0.05, pitch: 0.05 };
export const NATURE = {
  "park-day": { ...park, sunAz: 3.9, sunAlt: 0.75, weather: fair }, "park-dusk": { ...park, sunAz: 5.0, sunAlt: 0.04, weather: fair }, "park-night": { ...park, sunAz: 5.9, sunAlt: -0.5, moonAz: 0.5, moonAlt: 0.5, weather: { ...fair, cloud: 0.1 } }, "park-rain": { ...park, sunAz: 3.9, sunAlt: 0.6, weather: wet },
  "bank-day": { ...bank, sunAz: 1.5, sunAlt: 0.55, weather: fair }, "bank-dusk": { ...bank, sunAz: 0.95, sunAlt: 0.05, weather: fair }, "bank-night": { ...bank, eye: [90, 60, 2], heading: -2.3, pitch: 0, sunAz: 5.9, sunAlt: -0.5, moonAz: 4.0, moonAlt: 0.35, weather: { ...fair, cloud: 0.1 } }, "bank-rain": { ...bank, sunAz: 3.9, sunAlt: 0.6, weather: wet },
  "trees-day": { ...trees, sunAz: 3.9, sunAlt: 0.8, weather: fair }, "trees-dusk": { ...trees, sunAz: 5.1, sunAlt: 0.05, weather: fair }, "trees-night": { ...trees, sunAz: 5.9, sunAlt: -0.5, weather: { ...fair, cloud: 0.4 } }, "trees-rain": { ...trees, sunAz: 5.9, sunAlt: -0.12, weather: wet },
  "signal-day": { eye: [-56, 12, 1.75], heading: -0.1, pitch: 0.08, sunAz: 3.9, sunAlt: 0.8, weather: fair }, "signal-night": { eye: [-56, 12, 1.75], heading: -0.1, pitch: 0.08, sunAz: 5.9, sunAlt: -0.5, weather: fair },
  "bird-day": { eye: [-150, -330, 120], heading: 0.55, pitch: -0.4, sunAz: 4.2, sunAlt: 0.7, weather: fair }, "bird-bare": { eye: [-150, -330, 120], heading: 0.55, pitch: -0.4, sunAz: 4.2, sunAlt: 0.7, bare: true, weather: fair },
  "bird-photo": { eye: [-150, -330, 120], heading: 0.55, pitch: -0.4, sunAz: 4.2, sunAlt: 0.7, aerial: true, weather: fair },
  "crowd-day": { eye: [-40, -290, 60], heading: 0.1, pitch: -0.3, sunAz: 4.2, sunAlt: 0.6, weather: fair, crowd: true }, "crowd-weak": { eye: [-40, -290, 60], heading: 0.1, pitch: -0.3, sunAz: 4.2, sunAlt: 0.6, weather: fair, crowd: true, detail: 0.4 },
  "bare-day": { eye: [-22, -128, 1.75], heading: 0.42, pitch: -0.05, sunAz: 3.9, sunAlt: 0.75, bare: true, weather: fair },
  "park-low": { ...park, sunAz: 3.9, sunAlt: 0.75, quality: "low", weather: fair }, "bank-medium": { ...bank, sunAz: 1.5, sunAlt: 0.55, quality: "medium", weather: fair },
};
for (const shot of Object.values(NATURE)) { shot.place = shot.crowd ? undefined : "riverside"; shot.time = 12; }
