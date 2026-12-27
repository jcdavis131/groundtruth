// Building fronts drawn from wall length, height and seed alone. Every pattern is averaged over the pixel,
// so nothing crawls far away. All of it is invented; the page says so.
export const STYLE_VS = `
flat out vec4 fA;   // style, bay width, bays, side margin
flat out vec4 fB;   // storey height, ground storey height, upper storeys, shop front 0/1
flat out vec4 fC;   // opening x0, x1, y0, y1 in a bay
flat out vec4 fD;   // recess, panes across, panes up, pane tint
flat out vec3 fWall;
flat out vec3 fTrim;
uint hs(uint a, uint b) { a = a * 0x9E3779B1u ^ b * 0x85EBCA77u; a ^= a >> 15; a *= 0x2C1B3C6Du; a ^= a >> 12; a *= 0x297A2D39u; return a ^ (a >> 15); }
float r1(uint a, uint b) { return float(hs(a, b) >> 8) / 16777216.0; }
// whole: height of the whole building in dm if this is a lower part of it. All its parts are of one style.
void facadeStyle(uvec4 d, uint whole) {
  uint s = d.x; float H = max(float(d.y) * 0.1, 2.5), L = float(d.z) * 0.1;
  float a = r1(s, 1u), b = r1(s, 2u), c = r1(s, 3u), e = r1(s, 4u), g = r1(s, 5u);
  float A = max(H, float(whole) * 0.1);
  float style = A > 60.0 ? (a < 0.55 ? 0.0 : a < 0.8 ? 3.0 : 2.0) : A > 22.0 ? (a < 0.24 ? 0.0 : a < 0.5 ? 1.0 : a < 0.74 ? 2.0 : 3.0)
    : A > 9.0 ? (a < 0.5 ? 1.0 : a < 0.66 ? 2.0 : a < 0.8 ? 3.0 : 4.0) : (a < 0.45 ? 1.0 : 4.0);
  float fh = mix(3.4, 4.0, b), gh = H > 12.0 ? mix(4.3, 5.2, c) : 4.1, crown = H > 9.0 ? 1.05 : 0.6;
  // Upper storeys stay between 3.4 and 4 m whatever the height; the ground storey takes what is left (3.3 to 6.7 m).
  float walls = H - crown, n = max(0.0, floor((walls - 3.3) / (H > 14.0 ? fh : 3.4)));
  fh = n > 0.5 ? clamp((walls - gh) / n, 3.4, 4.0) : 3.5; gh = max(walls - n * fh, 2.0);
  float bay, x0, x1, y0, y1, deep, px, py;
  if (style < 0.5) { bay = mix(1.45, 1.9, c); x0 = 0.04; x1 = 0.04; y0 = e < 0.5 ? 0.12 : 0.85; y1 = fh - 0.55; deep = 0.06; px = 1.0; py = 1.0; }
  else if (style < 1.5) { bay = mix(2.6, 3.5, c); float w = mix(1.15, 1.6, e); x0 = (bay - w) * 0.5; x1 = x0; y0 = 0.85; y1 = min(fh - 0.55, 2.75); deep = 0.2; px = g < 0.6 ? 1.0 : 2.0; py = 2.0; }
  else if (style < 2.5) { bay = mix(2.9, 3.8, c); float w = mix(1.3, 1.9, e); x0 = (bay - w) * 0.5; x1 = x0; y0 = 0.6; y1 = fh - 0.5; deep = 0.3; px = 2.0; py = 2.0; }
  else if (style < 3.5) { bay = mix(3.4, 5.2, c); x0 = mix(0.25, 0.5, e); x1 = x0; y0 = 0.45 + 0.4 * g; y1 = fh - 0.45; deep = 0.42; px = 3.0; py = 1.0; }
  else { bay = mix(3.1, 4.4, c); float w = mix(1.3, 2.1, e); x0 = (bay - w) * 0.5; x1 = x0; y0 = 0.95; y1 = min(fh - 0.6, 2.5); deep = 0.1; px = 2.0; py = 1.0; }
  float m = style < 0.5 ? 0.12 : 0.55;
  float bays = L > 1.9 ? max(1.0, floor((L - 2.0 * m) / bay + 0.5)) : 0.0, w = bays > 0.0 ? (L - 2.0 * m) / bays : 1.0;
  float grow = (w - bay) * (style > 2.5 && style < 3.5 || style < 0.5 ? 0.0 : 0.5);
  x0 = max(0.04, x0 + grow); x1 = w - max(0.04, x1 + grow);
  if (x1 - x0 < 0.35) bays = 0.0;
  bool side = (style > 0.5 && style < 1.5 || style > 3.5) && H < 26.0 && r1(s + d.w * 7u, 9u) < 0.13;
  if (side || d.z == 0u) bays = 0.0;
  float shop = (H > 12.0 || g > 0.35) && L > 4.5 && !side && r1(s + d.w * 13u, 10u) > 0.18 ? 1.0 : 0.0;
  fA = vec4(style, w, bays, m); fB = vec4(fh, gh, n, shop); fC = vec4(x0, x1, y0, y1); fD = vec4(deep, px, py, c);
  vec3 wall, trim;
  if (style < 0.5) { wall = mix(vec3(0.10, 0.12, 0.135), vec3(0.24, 0.245, 0.24), e); trim = mix(vec3(0.09), vec3(0.42, 0.43, 0.44), b); }
  else if (style < 1.5) { wall = e < 0.42 ? vec3(0.300, 0.115, 0.072) : e < 0.62 ? vec3(0.175, 0.083, 0.062) : e < 0.84 ? vec3(0.44, 0.33, 0.215) : vec3(0.52, 0.49, 0.44); trim = mix(vec3(0.50, 0.46, 0.39), vec3(0.34, 0.31, 0.27), g); }
  else if (style < 2.5) { wall = mix(vec3(0.53, 0.475, 0.385), vec3(0.42, 0.40, 0.375), e); trim = wall * 1.12; }
  else if (style < 3.5) { wall = mix(vec3(0.42, 0.405, 0.375), vec3(0.30, 0.295, 0.285), e); trim = wall * 0.92; }
  else { wall = e < 0.3 ? vec3(0.60, 0.545, 0.44) : e < 0.55 ? vec3(0.62, 0.60, 0.56) : e < 0.75 ? vec3(0.47, 0.36, 0.27) : e < 0.9 ? vec3(0.36, 0.40, 0.39) : vec3(0.56, 0.43, 0.32); trim = mix(vec3(0.66), vec3(0.16, 0.15, 0.14), step(0.6, g)); }
  fWall = wall * mix(0.86, 1.12, r1(s, 11u)); fTrim = trim;
}
`;
export const FACADE = `
flat in vec4 fA; flat in vec4 fB; flat in vec4 fC; flat in vec4 fD; flat in vec3 fWall; flat in vec3 fTrim;
float ip(float x, float a, float b, float P) { float c = floor(x / P); return c * (b - a) + clamp(x - c * P - a, 0.0, b - a); }
// Share of the pixel (w wide) covered by the bars [a, b] repeated every P.
float bars(float x, float a, float b, float P, float w) { w = max(w, 1e-3); return sat((ip(x + 0.5 * w, a, b, P) - ip(x - 0.5 * w, a, b, P)) / w); }
float band(float x, float a, float b, float w) { w = max(w, 1e-3); return sat((min(x + 0.5 * w, b) - max(x - 0.5 * w, a)) / w); }
vec4 grain(vec2 u, vec2 dx, vec2 dy) { return textureGrad(tNoise, u, dx, dy); }

vec3 wallSkin(vec2 p, vec2 w, vec2 dx, vec2 dy, uint seed, out float rough) {
  float style = fA.x, fine = max(w.x, w.y);
  vec2 off = vec2(float(seed & 255u), float(seed >> 8)) * 0.37;
  vec4 big = grain(p * 0.045 + off, dx * 0.045, dy * 0.045), mid = grain(p * 0.31 + off, dx * 0.31, dy * 0.31), tiny = grain(p * 0.8, dx * 0.8, dy * 0.8);
  vec3 c = fWall * (0.84 + 0.32 * big.r); rough = 0.85;
  if (style < 0.5) rough = 0.25;
  else if (style < 1.5) {
    float row = floor(p.y / 0.0762), shift = mod(row, 2.0) * 0.109;
    float joint = max(bars(p.y, 0.0, 0.011, 0.0762, w.y), bars(p.x + shift, 0.0, 0.011, 0.219, w.x));
    float id = rnd(uint(int(row) + 4096), uint(int(floor((p.x + shift) / 0.219)) + 9000), seed);
    float show = 1.0 - smoothstep(0.03, 0.11, fine);
    c *= mix(1.0, 0.72 + 0.56 * id, show);
    c = mix(c, vec3(0.36, 0.335, 0.30), joint * 0.62);
    c *= (0.86 + 0.28 * tiny.g) * (0.82 + 0.36 * tiny.b);
  } else if (style < 2.5) {
    float row = floor(p.y / 0.46), shift = mod(row, 2.0) * 0.46;
    float joint = max(bars(p.y, 0.0, 0.014, 0.46, w.y), bars(p.x + shift, 0.0, 0.012, 0.92, w.x));
    float id = rnd(uint(int(row) + 4096), uint(int(floor((p.x + shift) / 0.92)) + 9000), seed);
    c *= mix(1.0, 0.88 + 0.24 * id, 1.0 - smoothstep(0.15, 0.5, fine));
    c *= (1.0 - 0.45 * joint) * (0.92 + 0.16 * mid.g) * (0.72 + 0.56 * tiny.b) * (0.92 + 0.16 * grain(p * 0.9, dx * 0.9, dy * 0.9).g);
  } else if (style < 3.5) {
    float joint = bars(p.y - fB.y, -0.012, 0.012, fB.x, w.y);
    c *= (1.0 - 0.5 * joint) * (0.8 + 0.4 * mid.r) * (0.92 + 0.16 * tiny.b);
    float hole = 1.0 - smoothstep(0.012, 0.012 + max(fine, 0.004), length(fract(p / vec2(1.2, 0.9)) * vec2(1.2, 0.9) - vec2(0.6, 0.45)));
    c *= 1.0 - 0.5 * hole * (1.0 - smoothstep(0.02, 0.05, fine));
  } else c *= (0.90 + 0.20 * mid.g) * (0.80 + 0.40 * tiny.b);
  // Rain streaks: noise pulled out downwards.
  float streak = grain(vec2(p.x * 0.55, p.y * 0.035) + off, vec2(dx.x * 0.55, dx.y * 0.035), vec2(dy.x * 0.55, dy.y * 0.035)).g;
  c *= 1.0 - (style < 0.5 ? 0.08 : 0.30) * smoothstep(0.5, 0.85, streak);
  return c;
}

// A box room behind the opening: q where the look enters, d its direction (across, up, in).
vec3 room(vec2 q, vec2 size, vec3 d, uint id, bool shop, float on, vec3 day, float far) {
  float r = rnd(id, 3u, 0u), D = shop ? 7.0 : mix(4.0, 7.5, r);
  vec3 tone1 = mix(vec3(0.62, 0.58, 0.52), vec3(0.42, 0.44, 0.45), rnd(id, 4u, 0u));
  vec3 lamp = (shop ? mix(vec3(1.0, 0.84, 0.62), vec3(0.92, 0.97, 1.0), rnd(id, 5u, 0u)) : mix(vec3(1.0, 0.70, 0.40), vec3(0.93, 0.95, 0.90), step(0.55, rnd(id, 5u, 0u)))) * on * (shop ? 0.27 : mix(0.10, 0.30, r));
  vec3 mean = tone1 * (day * 0.10 + lamp * 0.55);
#if ROOMS
  if (far > 0.98) return mean;
  vec3 t = vec3(((d.x > 0.0 ? size.x : 0.0) - q.x) / (abs(d.x) < 1e-4 ? 1e-4 : d.x), ((d.y > 0.0 ? size.y : 0.0) - q.y) / (abs(d.y) < 1e-4 ? 1e-4 : d.y), D / max(d.z, 1e-3));
  float s = min(abs(t.x), min(abs(t.y), t.z));
  vec3 h = vec3(q, 0.0) + d * s, c = tone1; float glow = 0.0;
  if (s == abs(t.y)) {
    if (d.y > 0.0) { c = vec3(0.68); vec2 g = abs(fract(vec2(h.x / size.x, h.z / 2.4)) - 0.5); glow = step(g.x, 0.32) * step(g.y, 0.09); }
    else c = mix(vec3(0.20, 0.14, 0.09), vec3(0.20, 0.21, 0.22), rnd(id, 6u, 0u));
  } else if (shop) {                              // stocked shelves along the back and sides
    float shelf = fract(h.y / 0.42), at = floor((s == t.z ? h.x : h.z + 3.0) / 0.31 + 40.0); uint g = id * 17u + uint(int(at)) * 5u + uint(int(h.y / 0.42) + 9);
    vec3 ware = mix(vec3(0.34, 0.27, 0.19), vec3(rnd(g, 1u, 2u), rnd(g, 2u, 2u), rnd(g, 3u, 2u)), 0.28) * (0.25 + 0.6 * rnd(g, 5u, 2u));
    c = h.y < 2.3 ? (shelf < 0.12 ? vec3(0.34, 0.31, 0.27) : shelf < 0.45 + 0.4 * rnd(g, 4u, 2u) ? ware : vec3(0.07, 0.065, 0.06)) : c * 0.55;
  } else if (s == t.z) { float pic = step(abs(h.x - size.x * 0.5), 0.45) * step(abs(h.y - 1.6), 0.35); c = mix(c * 0.9, c * 0.45, pic); }
  else c *= 0.82;
  float depth = h.z;
#if ROOMS > 1
  for (int k = 0; k < 2; k++) {                   // low furniture in two rows
    float z = shop ? (k == 0 ? 0.8 : 3.2) : (k == 0 ? 1.1 : 2.9), at = z / max(d.z, 1e-3);
    if (at > s) break;
    vec2 p = q + d.xy * at; float cell = shop ? 0.85 : 0.75, i = floor(p.x / cell); uint fid = id * 31u + uint(int(i) + 64) * 7u + uint(k);
    float tall = (shop ? 0.5 : 0.35) + rnd(fid, 1u, 1u) * (shop ? 1.5 : 1.1), in1 = abs(fract(p.x / cell) - 0.5);
    if (p.y < tall && in1 < 0.42 && rnd(fid, 2u, 1u) < 0.62) {
      c = mix(vec3(0.10, 0.09, 0.08), vec3(0.42, 0.34, 0.27), rnd(fid, 3u, 1u)) * (0.75 + 0.5 * step(0.5, fract(p.y * 2.6)));
      if (shop) c = mix(c, vec3(rnd(fid, 4u, uint(int(p.y * 2.6))), rnd(fid, 5u, 1u), rnd(fid, 6u, 1u)) * 0.4, 0.22);
      glow = 0.0; depth = z; break;
    }
  }
#endif
  vec3 light1 = day * 0.34 * exp(-depth * 0.42) + lamp * (0.30 + 0.9 / (1.0 + 0.10 * depth * depth)) * (shop ? 0.8 : 1.0) * mix(0.55, 1.15, sat(h.y / size.y));
  return mix(c * light1 + glow * lamp * 3.2, mean, far);
#else
  return mean;
#endif
}

vec3 facade(vec3 P, vec3 N, vec3 V, vec2 uv, vec4 F, float dist) {
  uint seed = uint(F.x + 0.5); float H = F.y * 0.1, L = F.z * 0.1, x = uv.x - F.w * 0.1, y = uv.y;
  bool parapet = F.z < 0.5;
  vec2 dx = dFdx(uv), dy = dFdy(uv), w = abs(dx) + abs(dy); float fine = max(w.x, w.y);
  vec3 T = vec3(-N.y, N.x, 0.0), look = vec3(-dot(V, T), -V.z, max(dot(V, N), 0.02));
  Surf s; s.N = N; s.h = max(y, 0.0); s.sunk = 1.0; s.glow = vec3(0.0); s.mirror = 0.0; s.f0 = 0.0; s.ao = 1.0;
  float style = fA.x;
  vec3 wall = wallSkin(uv, w, dx, dy, seed, s.rough);
  s.alb = wall;
  // Foot of the wall: splash dirt and less sky.
  float foot = exp(-max(y, 0.0) * 1.7);
  s.ao *= 1.0 - 0.5 * foot; s.alb *= 1.0 - 0.28 * foot;
  if (parapet) {
    float cap = band(y, H + 0.46, H + 0.8, w.y);
    s.alb = mix(s.alb, fTrim * 0.95, cap); s.ao *= 1.0 - 0.45 * band(y, H + 0.32, H + 0.46, w.y);
    return shade(s, P, V, N);
  }
  float top = fB.y + fB.x * fB.z;                 // where the last storey ends
  bool ground = y < fB.y; bool shop = ground && fB.w > 0.5;
  if (style > 0.5 && style < 2.5) {               // cornice and the band over the ground storey
    float a = band(y, top + 0.35, top + 0.62, w.y), b = band(y, top + 0.75, H, w.y), c = fB.z > 0.5 ? band(y, fB.y - 0.32, fB.y - 0.06, w.y) : 0.0;
    s.alb = mix(s.alb, fTrim * 0.95, max(max(a, b), c));
    s.ao *= 1.0 - 0.5 * max(band(y, top + 0.12, top + 0.35, w.y), max(band(y, top + 0.62, top + 0.75, w.y), fB.z > 0.5 ? band(y, fB.y - 0.5, fB.y - 0.32, w.y) : 0.0));
  } else if (style > 3.5) s.alb = mix(s.alb, fTrim, band(y, top + 0.3, H, w.y));
  float W = fA.y, n = fA.z, x0 = fC.x, x1 = fC.y, y0 = fC.z, y1 = fC.w, deep = fD.x, px = fD.y, py = fD.z, m = fA.w;
  float storey = floor((y - fB.y) / fB.x), cellH = fB.x, base = fB.y + storey * fB.x;
  if (ground) { storey = -1.0; cellH = fB.y; base = 0.0; }
  float sx = x - m;
  if (shop) {
    n = max(1.0, floor((L - 2.0 * m) / 5.2 + 0.5)); W = (L - 2.0 * m) / n;
    x0 = 0.28; x1 = W - 0.28; y0 = 0.5; y1 = min(fB.y - 1.0, 3.5); deep = 0.22; px = max(1.0, floor((x1 - x0) / 1.7 + 0.5)); py = 1.0;
  } else if (ground) { y0 = max(y0, 1.05); y1 = min(fB.y - 0.75, y0 + 1.75); if (fB.z < 0.5) y1 = min(y1, 2.8); }
  if (n < 0.5 || y > top + 0.05) return shade(s, P, V, N);
  float i = clamp(floor(sx / W), 0.0, n - 1.0), fx = sx - i * W, fy = y - base;
  uint id = hsh(seed, uint(int(i) + 1) + uint(F.w) * 5u, uint(int(storey) + 2));
  bool door = ground && L > 4.5 && i == floor(rnd(seed, uint(F.w), 77u) * n);
  if (door) {
    float half1 = shop ? 0.95 : 0.6, mid = W * 0.5;
    if (!shop) { x0 = mid - half1; x1 = mid + half1; y0 = 0.03; y1 = min(2.45, fB.y - 0.4); px = shop ? 2.0 : 1.0; py = 1.0; }
    else if (abs(fx - mid) < half1) { x0 = mid - half1; x1 = mid + half1; y0 = 0.03; px = 2.0; deep = 0.5; }
  }
  // Openings, averaged over the pixel.
  float inX = band(sx, 0.0, n * W, w.x), op;
  if (ground) op = band(fx, x0, x1, w.x) * band(fy, y0, y1, w.y);
  else op = bars(sx, x0, x1, W, w.x) * inX * bars(y - fB.y, y0, y1, fB.x, w.y) * step(0.0, y);
  if (style > 0.5 && !shop) {                     // sill, its stain, and the lintel
    float across = ground ? band(fx, x0 - 0.1, x1 + 0.1, w.x) : bars(sx, max(0.0, x0 - 0.1), min(W, x1 + 0.1), W, w.x) * inX;
    float sill = across * band(fy, y0 - 0.13, y0, w.y), head = across * band(fy, y1, y1 + 0.24, w.y), under = across * band(fy, y0 - 0.75, y0 - 0.13, w.y);
    if (style < 2.5) s.alb = mix(s.alb, fTrim, max(sill, head * 0.85) * (door && fy < 1.0 ? 0.0 : 1.0));
    s.alb *= 1.0 - 0.22 * under * sat(1.0 - (y0 - fy) * 1.2); s.ao *= 1.0 - 0.25 * across * band(fy, y0 - 0.22, y0 - 0.13, w.y);
  }
  if (shop) {
    float sign1 = band(fy, y1 + 0.12, min(fB.y - 0.4, y1 + 1.0), w.y);   // a plain painted band, never lettered
    float pick = rnd(seed, 21u, uint(i) >> 1u);
    vec3 paint = pick < 0.3 ? vec3(0.04, 0.043, 0.047) : pick < 0.45 ? vec3(0.055, 0.095, 0.085) : pick < 0.6 ? vec3(0.19, 0.055, 0.045) : pick < 0.75 ? vec3(0.045, 0.065, 0.12) : pick < 0.88 ? vec3(0.46, 0.43, 0.36) : vec3(0.17, 0.13, 0.095);
    s.alb = mix(s.alb, paint, sign1 * 0.9); s.alb = mix(s.alb, s.alb * 0.4 + 0.02, band(fx, x0, x1, w.x) * band(fy, 0.02, y0, w.y) * 0.8);
    s.ao *= 1.0 - 0.4 * band(fy, y1, y1 + 0.12, w.y);
  }
  if (style < 0.5 && !ground) { s.f0 = 0.07; s.mirror = 0.85; s.rough = 0.2; }
  vec3 front = shade(s, P, V, N);
  if (op < 0.004) return front;

  // Look through the opening to the pane, set back by its depth.
  vec2 lean = look.xy / look.z * deep;
  lean = clamp(lean, -vec2(W, cellH), vec2(W, cellH));
  vec2 q = vec2(fx, fy) + lean, fw2 = w * 1.2 + 0.002;
  float pane = band(q.x, x0, x1, fw2.x) * band(q.y, y0, y1, fw2.y);
  float blur = smoothstep(0.30, 1.0, max(w.x / W, w.y / cellH) * 1.6);
  if (blur > 0.0) pane = mix(pane, sat(1.0 - abs(lean.x) / (x1 - x0)) * sat(1.0 - abs(lean.y) / (y1 - y0)), blur);
  // The sunlit part of the recess.
  float into = dot(light.xyz, N); vec2 sl = vec2(dot(light.xyz, T), light.z) / max(into, 0.05) * deep, q2 = q + sl;
  float sunIn = into > 0.0 ? band(q2.x, x0, x1, fw2.x + 0.03) * band(q2.y, y0, y1, fw2.y + 0.03) : 0.0;
  sunIn = mix(sunIn, sat(1.0 - abs(sl.x) / (x1 - x0)) * sat(1.0 - abs(sl.y) / (y1 - y0)), blur);

  // Reveal: sides, head and sill of the opening.
  Surf r = s; r.f0 = 0.0; r.mirror = 0.0; r.alb = style < 0.5 ? fTrim * 0.6 : mix(wall, fTrim, 0.35); r.sunk = 0.35;
  r.ao = s.ao * (q.y > y1 ? 0.38 : q.y < y0 ? 0.95 : 0.62);
  if (q.y < y0) { r.sunk = 0.9; }
  // Frame and glazing bars.
  float fr = shop ? 0.06 : style < 0.5 ? 0.035 : 0.055, pw = (x1 - x0) / px, ph = (y1 - y0) / py;
  float bar = max(bars(q.x - x0 + fr * 0.5, 0.0, fr, pw, w.x), bars(q.y - y0 + fr * 0.5, 0.0, fr, ph, w.y));
  bar = max(bar, 1.0 - band(q.x, x0 + fr, x1 - fr, w.x) * band(q.y, y0 + fr, y1 - fr, w.y));
  if (shop) bar = max(bar, band(q.y, y1 - 0.75, y1 - 0.69, w.y));
  bar = mix(bar, 0.12, blur);
  Surf f = s; f.f0 = 0.04; f.mirror = 0.25; f.rough = 0.4; f.sunk = sunIn; f.ao = s.ao * 0.75;
  f.alb = style > 0.5 && style < 1.5 && rnd(seed, 31u, 0u) < 0.6 && !shop ? vec3(0.55) : style > 3.5 && !shop ? vec3(0.5) : vec3(0.055, 0.055, 0.06);
  if (style < 0.5) f.alb = fTrim;

  // Glass: each pane sits a hair out of true, so reflections break up from pane to pane.
  uint pid = id * 3u + uint(int(floor((q.x - x0) / pw)) + 8) * 11u + uint(int(floor((q.y - y0) / ph)) + 8);
  vec3 G = normalize(N + (T * (rnd(pid, 1u, 9u) - 0.5) + vec3(0.0, 0.0, 1.0) * (rnd(pid, 2u, 9u) - 0.5)) * 0.022 * (1.0 - blur));
  float nv = sat(dot(G, V)), f0 = style < 0.5 ? mix(0.13, 0.26, fD.w) : 0.055, fres = f0 + (1.0 - f0) * pow(1.0 - nv, 5.0);
  vec3 tint = style < 0.5 ? mix(vec3(0.78, 0.92, 0.97), vec3(0.90, 0.93, 0.88), rnd(seed, 32u, 0u)) : vec3(1.0);
  float share = shop ? 0.80 : style < 0.5 || style > 2.5 && style < 3.5 ? 0.40 : 0.36;
  float floorOn = style < 0.5 || style > 2.5 && style < 3.5 ? rnd(seed, uint(int(storey) + 3), 55u) : 0.5;
  float on = step(rnd(id, 7u, 0u), share * (0.4 + 1.2 * floorOn));
  on = mix(on, share, blur) * tone.y;
  vec3 dayIn = ambient(N) / PI * 0.8 * mix(1.0, 0.5, s.ao < 0.8 ? 1.0 : 0.0);
  vec3 through = room(vec2(q.x, q.y), vec2(W, cellH), normalize(look), id, shop, on, dayIn, blur);
  if (!shop) {                                    // blinds or curtains just behind the glass
    float how = rnd(id, 8u, 0u), kind = rnd(seed, 33u, 0u), drop = how < 0.35 ? 0.0 : how < 0.8 ? (how - 0.35) * 1.5 : 1.0, cover;
    vec3 cloth = mix(vec3(0.62, 0.58, 0.50), vec3(0.48, 0.50, 0.52), rnd(id, 9u, 0u));
    if (kind < 0.6 || style < 0.5) { cover = band(q.y, y1 - drop * (y1 - y0), y1, w.y); cloth *= 0.72 + 0.28 * mix(step(0.35, fract(q.y / 0.05)), 0.65, smoothstep(0.01, 0.04, w.y)); }
    else { float side = drop * 0.45 * (x1 - x0); cover = 1.0 - band(q.x, x0 + side, x1 - side, w.x); cloth *= 0.8 + 0.2 * sin(q.x * 46.0) * (1.0 - smoothstep(0.02, 0.07, w.x)); }
    cover = mix(cover, 0.3, blur);
    vec3 behind = cloth * (dayIn * 0.75 + lightCol.rgb / PI * 0.45 * sat(into) * sunIn * lit(P, N, s.h) + vec3(1.0, 0.72, 0.42) * 0.13 * on);
    through = mix(through, behind, cover * 0.92);
  }
  if (door && !shop) through = mix(vec3(0.10, 0.075, 0.055), vec3(0.05, 0.08, 0.09), rnd(seed, 35u, 0u)) * dayIn * 2.0 * (0.7 + 0.3 * band(q.x, x0 + 0.25, x1 - 0.25, w.x) * band(q.y, 1.2, 2.1, w.y));
  vec3 mirror = skyline(reflect(-V, G), P, s.h, false) * mix(0.7, 1.0, s.ao);
  float sunOn = sunIn > 0.0 && into > 0.0 ? lit(P, N, s.h) * sunIn : 0.0;
  vec3 glass = through * tint * (1.0 - fres) * (style < 0.5 ? 0.62 : 0.86) + mirror * fres * tint + lightCol.rgb * sunOn * into * f0 * min(ggx(G, V, light.xyz, 0.09), 250.0);
  float dirt = grain(uv * 0.4, dx * 0.4, dy * 0.4).g; glass += vec3(0.02) * dirt * (ambient(N) * 0.3 + lightCol.rgb * sunOn * 0.25) / PI;
  vec3 inner = pane > 0.004 ? mix(glass, bar > 0.01 ? shade(f, P, V, N) : glass, bar) : vec3(0.0);
  vec3 hole = mix(pane < 0.996 ? shade(r, P, V, N) : vec3(0.0), inner, pane);
  return mix(front, hole, op);
}
`;
