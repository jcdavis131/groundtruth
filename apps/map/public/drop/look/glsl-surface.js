// Ground, roads, pavements and roofs; walls go to the facade.
import { FRAME, COMMON, LIGHT } from "./glsl-common.js";
import { STYLE_VS, FACADE } from "./glsl-facade.js";
import { GROUND } from "./glsl-nature.js";
export const SURFACE_VS = FRAME + `
layout(location = 0) in vec3 aPos; layout(location = 1) in vec2 aUv; layout(location = 2) in ivec4 aNormal; layout(location = 3) in uvec4 aData; layout(location = 4) in uint aWhole;
out vec3 vP; out vec2 vUv; out vec3 vN; out float vEnd; flat out int vKind; flat out vec4 vF;
` + STYLE_VS + `
void main() {
  vP = aPos; vUv = aUv; vN = vec3(aNormal.xyz) / 127.0; vKind = aNormal.w; vF = vec4(aData); vEnd = float(aNormal.w == 6 ? aData.x : aData.w) * 0.1;
  if (aNormal.w == 3) facadeStyle(aData, aWhole); else { fA = vec4(0.0); fB = vec4(0.0); fC = vec4(0.0); fD = vec4(0.0); fWall = vec3(0.0); fTrim = vec3(0.0); }
  gl_Position = vp * vec4(aPos, 1.0);
}`;
export const DEPTH_VS = FRAME + `layout(location = 0) in vec3 aPos; void main() { gl_Position = sm * vec4(aPos, 1.0); gl_Position.z = max(gl_Position.z, -0.999); }`;
export const DEPTH_FS = `void main() {}`;
export const SURFACE_FS = FRAME + COMMON + LIGHT + `
in vec3 vP; in vec2 vUv; in vec3 vN; in float vEnd; flat in int vKind; flat in vec4 vF;
uniform sampler2D tAerial; uniform vec4 uBox; uniform vec2 uPhoto, uStreet;   // uPhoto: strength, texels a side; uStreet: traffic on the left, no yellow line
out vec4 oC;
` + FACADE + GROUND + `
vec3 photo(vec2 p, vec2 dx, vec2 dy, out float green, out float have) {
  vec2 span = uBox.zw - uBox.xy, u = vec2((p.x - uBox.x) / span.x, (uBox.w - p.y) / span.y), k = vec2(1.0, -1.0) / span;
  have = uPhoto.x * step(0.0, min(min(u.x, u.y), min(1.0 - u.x, 1.0 - u.y)));
  green = 0.0;
  if (have <= 0.0) return vec3(0.0);
  vec3 c = textureGrad(tAerial, u, dx * k, dy * k).rgb;
  float level = log2(uPhoto.y / span.x * 14.0), mean = lum(textureLod(tAerial, u, level).rgb), l = max(lum(c), 0.004);
  // Leaves and lawn, not the blue-green cast of a shadow: green must beat both red and blue.
  // Asked over some 8 m as well, or every small tree crown would leave a patch of moss on the pavement.
  vec3 wide = textureLod(tAerial, u, log2(uPhoto.y / span.x * 8.0)).rgb;
  green = smoothstep(0.03, 0.13, (c.g - max(c.r, c.b * 1.04)) / l) * smoothstep(0.02, 0.09, (wide.g - max(wide.r, wide.b * 1.04)) / max(lum(wide), 0.004));
  float r = l / max(mean, 0.01);
  c *= mix(1.0, 0.62 / max(r, 0.12), 0.45 * (1.0 - smoothstep(0.25, 0.62, r)));   // lift shadows printed in the photo
  c *= pow(0.17 / clamp(mean, 0.04, 0.6), 0.35);
  c = mix(vec3(lum(c)) * vec3(1.03, 1.0, 0.94), c, mix(0.42, 1.0, green));   // the shadow side of the photo is blue; paving is not
  return clamp(c, 0.015, 0.62);
}
void wetten(inout Surf s, vec2 p, vec2 dx, vec2 dy, float pool) {
  if (tone.w <= 0.0) return;
  float n = grain(p * 0.07, dx * 0.07, dy * 0.07).r, puddle = smoothstep(0.62 - 0.22 * tone.w, 0.70 - 0.2 * tone.w, n + pool);
  s.alb *= mix(1.0, 0.55, tone.w); s.rough = mix(s.rough, mix(0.38, 0.06, puddle), tone.w); s.f0 = mix(s.f0, 0.03, tone.w); s.mirror = max(s.mirror, tone.w * mix(0.42, 1.0, puddle));
  s.N = normalize(mix(s.N, vec3(0.0, 0.0, 1.0), puddle * tone.w));
}
float line(float t, float c, float half1, float w) { return band(t, c - half1, c + half1, w); }

Surf road(vec3 P, vec3 N) {
  Surf s; s.N = N; s.h = 0.0; s.ao = 1.0; s.sunk = 1.0; s.glow = vec3(0.0); s.f0 = 0.02; s.mirror = 0.0; s.rough = 0.8;
  vec2 p = P.xy, dx = dFdx(p), dy = dFdy(p), w = abs(dFdx(vUv)) + abs(dFdy(vUv)); float fine = max(length(dx), length(dy));
  float a = vUv.x, t = vUv.y, cls = vF.x, hw = vF.y * 0.01, dir = vF.z - 1.0, d = vEnd;
  float dw = abs(dFdx(vEnd)) + abs(dFdy(vEnd)); bool inside = d <= 0.0;
  vec4 big = grain(p * 0.021, dx * 0.021, dy * 0.021), mid = grain(p * 0.17, dx * 0.17, dy * 0.17), tiny = grain(p * 0.43, dx * 0.43, dy * 0.43), near = grain(p * 1.7, dx * 1.7, dy * 1.7);
  float tone1 = mix(0.062, 0.125, big.r) * (cls > 3.5 ? 1.25 : 1.0);
  vec3 c = vec3(1.0, 0.985, 0.955) * tone1 * (0.91 + 0.18 * mid.g) * (0.45 + 1.10 * tiny.b) * (0.6 + 0.8 * near.b);
  // Lanes.
  float each = 3.3, sides = dir == 0.0 ? 1.0 : 0.0, usable = cls > 2.5 ? min(hw, 3.4 + 0.0 * hw) : hw - 0.35;
  float lanes = dir == 0.0 ? max(1.0, floor(usable / each)) : max(1.0, floor(2.0 * usable / each)), lw = dir == 0.0 ? usable / lanes : 2.0 * usable / lanes;
  float lt = dir == 0.0 ? abs(t) : t + usable, inLane = lt - lw * (floor(lt / lw) + 0.5), on = step(lt, lanes * lw) * step(0.0, lt);
  if (!inside) {
    float track = exp(-pow((abs(inLane) - 0.85) / 0.28, 2.0)), oil = exp(-pow(inLane / 0.35, 2.0));
    c *= 1.0 + on * (0.10 * track - 0.16 * oil * mid.r) * step(cls, 3.5);
    // Repairs: rectangles with a dark sealed edge.
    float ci = floor(a / 11.0), li = floor((t + 40.0) / 3.1); uint pid = hsh(uint(int(ci) + 512), uint(int(li)), uint(vF.y));
    if (rnd(pid, 1u, 0u) < 0.13) {
      vec2 q = vec2(a - ci * 11.0, t + 40.0 - li * 3.1), h = vec2(1.0 + 3.6 * rnd(pid, 2u, 0u), 0.5 + 0.9 * rnd(pid, 3u, 0u)), o = abs(q - vec2(5.5, 1.55)) - h;
      float e = max(o.x, o.y), body = 1.0 - smoothstep(-0.5 * w.x, 0.5 * w.x + 0.02, e);
      c *= mix(1.0, mix(0.66, 1.18, rnd(pid, 4u, 0u)), body); c *= 1.0 - 0.45 * (1.0 - smoothstep(0.03, 0.05 + fine, abs(e)));
    }
    // An iron cover now and then.
    float mi = floor(a / 43.0); vec2 mc = vec2(a - (mi + 0.2 + 0.6 * rnd(uint(int(mi) + 99), uint(vF.y), 3u)) * 43.0, t - (rnd(uint(int(mi) + 99), 4u, 3u) - 0.5) * hw);
    float mr = length(mc); c = mix(c, vec3(0.055, 0.05, 0.045) * (0.7 + 0.6 * step(0.5, fract((mc.x + mc.y) * 14.0)) * (1.0 - smoothstep(0.01, 0.04, fine))), (1.0 - smoothstep(0.33 - fine, 0.33 + fine, mr)) * step(cls, 3.5));
    c *= 1.0 - 0.4 * (1.0 - smoothstep(0.03, 0.05 + fine, abs(mr - 0.36))) * step(cls, 3.5);
  }
  float ck = grain(p * 0.043, dx * 0.043, dy * 0.043).a, ck2 = grain(p * 0.16 + 0.3, dx * 0.16, dy * 0.16).a, seeCracks = 1.0 - smoothstep(0.02, 0.12, fine);
  c *= 1.0 - seeCracks * (0.55 * (1.0 - smoothstep(0.008, 0.03 + fine * 0.3, ck)) * smoothstep(0.42, 0.6, big.g) + 0.35 * (1.0 - smoothstep(0.02, 0.09, ck2)) * smoothstep(0.60, 0.72, big.r));
  c *= 1.0 - 0.35 * smoothstep(hw - 0.7, hw, abs(t)) * step(cls, 3.5) * (inside ? 0.0 : 1.0);   // gutter
  // Paint, worn by the traffic.
  float wear = mix(0.35, 1.0, smoothstep(0.30, 0.55, mid.g * 0.6 + tiny.g * 0.4)) * 0.92;
  // Traffic on the left mirrors the paint; where no line is yellow, one white line parts the directions: broken, or unbroken between two lanes and more each way.
  float white = 0.0, yellow = 0.0, side = 1.0 - 2.0 * uStreet.x; bool plain = uStreet.y > 0.5;
  if (!inside && cls < 3.5) {
    float open = band(d, cls < 0.5 ? -99.0 : 5.6, 999.0, dw), dash = cls < 0.5 ? bars(a, 0.0, 3.0, 12.0, w.x) : bars(a, 0.0, 3.0, 9.0, w.x);
    if (dir == 0.0) {
      if (plain) white = cls < 2.5 || hw > 4.2 ? line(t, 0.0, 0.055, w.y) * (lanes > 1.5 ? 1.0 : dash) : 0.0;
      else if (cls < 2.5) yellow = max(line(t, 0.12, 0.055, w.y), line(t, -0.12, 0.055, w.y));
      else if (hw > 4.2) yellow = line(t, 0.0, 0.055, w.y) * dash;
      if (lanes > 1.5 && cls < 2.5) white += line(lt, lw * floor(lt / lw + 0.5), 0.055, w.y) * dash * step(0.5, floor(lt / lw + 0.5)) * step(floor(lt / lw + 0.5), lanes - 0.5);
    } else if (lanes > 1.5) {
      float k = floor(lt / lw + 0.5); white = line(lt, lw * k, 0.055, w.y) * dash * step(0.5, k) * step(k, lanes - 0.5);
    }
    if (cls < 1.5) {
      float left = dir * -side * (hw - 0.3), edge = line(t, left, 0.06, w.y);
      if (dir != 0.0) { if (plain) white = max(white, edge); else yellow = max(yellow, edge); white = max(white, line(t, -left, 0.06, w.y)); }
      else white = max(white, line(abs(t), hw - 0.3, 0.06, w.y));
    }
    white *= open; yellow *= open;
    if (cls > 0.5) {
      float kerb1 = band(t, -hw + 0.35, hw - 0.35, w.y);
      if (cls < 2.5) white = max(white, bars(t + 20.0, 0.0, 0.5, 1.05, w.y) * band(d, 0.7, 3.5, dw) * kerb1);
      else white = max(white, (band(d, 0.7, 0.95, dw) + band(d, 3.0, 3.25, dw)) * kerb1);
      vec2 gd = vec2(dFdx(vEnd), dFdy(vEnd)), ga = vec2(dFdx(vUv.x), dFdy(vUv.x)); float away = sign(dot(gd, ga));
      float mine = dir == 0.0 ? step(0.0, -away * side * t) : step(0.0, -away * dir);
      white = max(white, band(d, 4.7, 5.15, dw) * mine * kerb1);
    }
  }
  float paint1 = max(white, yellow) * wear;
  c = mix(c, mix(vec3(0.58, 0.58, 0.56), vec3(0.56, 0.36, 0.045), yellow > white ? 1.0 : 0.0) * (0.75 + 0.4 * tiny.b), paint1);
  s.alb = c; s.rough = mix(0.82, 0.6, paint1);
  float bump = (1.0 - smoothstep(0.004, 0.03, fine)) * 0.35;
  s.N = normalize(N + vec3(near.b - 0.5, grain(p.yx * 1.7 + 0.5, dx.yx * 1.7, dy.yx * 1.7).b - 0.5, 0.0) * bump);
  wetten(s, p, dx, dy, 0.12 * smoothstep(hw - 1.4, hw, abs(t)) * step(cls, 3.5));
  return s;
}
Surf pavement(vec3 P, vec3 N) {
  Surf s; s.N = N; s.h = 0.1; s.ao = 1.0; s.sunk = 1.0; s.glow = vec3(0.0); s.f0 = 0.0; s.mirror = 0.0; s.rough = 0.85;
  vec2 p = P.xy, dx = dFdx(p), dy = dFdy(p), w = abs(dFdx(vUv)) + abs(dFdy(vUv)); float fine = max(length(dx), length(dy));
  vec4 big = grain(p * 0.03, dx * 0.03, dy * 0.03), mid = grain(p * 0.4, dx * 0.4, dy * 0.4), tiny = grain(p * 0.6, dx * 0.6, dy * 0.6), dust = grain(p * 2.1, dx * 2.1, dy * 2.1);
  vec3 c = mix(vec3(0.30, 0.285, 0.26), vec3(0.42, 0.405, 0.375), big.r) * (0.90 + 0.20 * mid.g) * (0.72 + 0.56 * tiny.b) * (0.84 + 0.32 * dust.b);
  if (abs(N.z) < 0.5) { s.alb = c * 0.85; s.ao = 0.7; return s; }
  float slab = rnd(uint(int(floor(vUv.x / 1.52)) + 9999), uint(int(floor((vUv.y + 60.0) / 1.1))), 5u);
  c *= mix(1.0, 0.88 + 0.24 * slab, 1.0 - smoothstep(0.3, 1.2, fine));
  float joint = max(bars(vUv.x, 0.0, 0.016, 1.52, w.x), bars(vUv.y + 60.0, 0.0, 0.016, 1.1, w.y));
  c *= 1.0 - 0.6 * joint;
  vec2 gc = floor(p / 0.42); uint gid = hsh(uint(int(gc.x) + 65536), uint(int(gc.y) + 65536), 8u);   // old gum, trodden flat
  float spot = length(p - (gc + 0.2 + 0.6 * vec2(rnd(gid, 1u, 1u), rnd(gid, 2u, 1u))) * 0.42), wide = 0.010 + 0.014 * rnd(gid, 3u, 1u);
  c *= 1.0 - 0.38 * step(rnd(gid, 4u, 1u), 0.30) * (1.0 - smoothstep(wide - fine * 0.5, wide + fine * 0.5 + 0.004, spot)) * (1.0 - smoothstep(0.012, 0.03, fine));
  c *= 1.0 - 0.18 * smoothstep(0.55, 0.75, grain(p * 0.11, dx * 0.11, dy * 0.11).r);
  c *= 1.0 - 0.4 * (1.0 - smoothstep(0.01, 0.03 + fine * 0.3, grain(p * 0.05 + 0.2, dx * 0.05, dy * 0.05).a)) * step(0.55, big.g) * (1.0 - smoothstep(0.02, 0.12, fine));
  s.alb = c; wetten(s, p, dx, dy, -0.06);
  return s;
}
Surf ground(vec3 P, vec3 N) {
  Surf s; s.N = N; s.h = 0.0; s.ao = 1.0; s.sunk = 1.0; s.glow = vec3(0.0); s.f0 = 0.0; s.mirror = 0.0; s.rough = 0.9;
  vec2 p = P.xy, dx = dFdx(p), dy = dFdy(p); float fine = max(length(dx), length(dy)), green, have;
  vec3 shot = photo(p, dx, dy, green, have);
  vec4 big = grain(p * 0.017, dx * 0.017, dy * 0.017), mid = grain(p * 0.23, dx * 0.23, dy * 0.23), tiny = grain(p * 0.57, dx * 0.57, dy * 0.57);
  // A photo square is over half a metre: from afar it is the ground, from close by it only says how light and how green.
  float far = smoothstep(35.0, 150.0, distance(eye.xyz, P)), close = 1.0 - smoothstep(0.03, 0.35, fine);
  vec4 map = coverAt(p, fine, mid, tiny); float bare = 1.0 - have, known = sat(map.r + map.g + map.b + map.a);
  // The map says what the photo only suggests; where it says nothing the photo decides.
  float lawn = mix(green * have, max(map.r, map.g), known * mix(0.75, 1.0, bare)), floor1 = map.g, sandy = map.b * (1.0 - map.a), paving = map.a;
  // Neither photo nor map: yards and lots. Paved near walls, worn earth and thin grass where nothing stands.
  float blank = bare * (1.0 - known), built = cityAt(p).z, worn = grain(p * 0.0072 + 0.4, dx * 0.0072, dy * 0.0072).r * 0.62 + mix(mid.r, big.r, smoothstep(0.08, 0.5, fine)) * 0.20 + big.g * 0.18;
  // Between many houses what is left over is mostly paved: the more of the ground around lies under roofs, the more often the dice say so.
  // Few roofs weigh nothing. They can mean gardens, or that nobody has mapped the houses yet.
  worn += 0.02 - built * 0.22 - 0.28 * smoothstep(0.18, 0.42, roofedAt(p));
  float scrub = bare * smoothstep(0.44, 0.56, worn), dirt = bare * smoothstep(0.36, 0.46, worn);
  // A mapped lawn, wood or beach ends in earth, not in a seam of paving.
  dirt = max(dirt, have * smoothstep(0.0, 0.2, known - paving) * (1.0 - paving));
  vec3 slab = mix(vec3(0.25, 0.24, 0.215), vec3(0.35, 0.335, 0.30), big.r) * mix(1.0, clamp(lum(shot) / 0.19, 0.72, 1.25), have * 0.7);
  slab = mix(slab, slab * vec3(0.80, 0.78, 0.76), blank * 0.8);
  // Mapped paving is laid: big flags with thin joints, near enough to see.
  float joint = max(bars(p.x * 0.96 + p.y * 0.28, 0.0, 0.02, 1.8, fine * 1.3), bars(p.y * 0.96 - p.x * 0.28, 0.0, 0.02, 1.8, fine * 1.3));
  slab *= 1.0 - 0.35 * paving * joint * close;
  // Lawn: broad tones, a little dry, blades close by.
  float dry = smoothstep(0.50, 0.78, big.r * 0.7 + mid.g * 0.3); vec2 stem = vec2(p.x * 3.1, p.y * 1.3); float blade = grain(stem, vec2(dx.x * 3.1, dx.y * 1.3), vec2(dy.x * 3.1, dy.y * 1.3)).b;
  vec3 grass = mix(mix(vec3(0.046, 0.078, 0.020), vec3(0.082, 0.112, 0.034), mix(mid.r, big.g, smoothstep(0.08, 0.5, fine) * 0.8)), vec3(0.150, 0.135, 0.062), dry * 0.55) * mix(1.0, clamp(lum(shot) / 0.12, 0.7, 1.4), have * 0.6);
  grass *= mix(1.0, (0.35 + 0.85 * tiny.b + 0.45 * blade) * (0.7 + 0.6 * mid.g), close) * (0.88 + 0.24 * big.g);
  // Under woods: old leaves and earth with green coming through.
  vec3 litter = mix(vec3(0.105, 0.080, 0.048), vec3(0.068, 0.070, 0.034), smoothstep(0.35, 0.65, mid.r)) * mix(1.0, 0.45 + 1.1 * tiny.b, close); litter = mix(litter, grass * 0.7, smoothstep(0.52, 0.70, mid.g) * 0.7);
  vec3 earth = mix(vec3(0.185, 0.150, 0.108), vec3(0.235, 0.205, 0.160), mid.g) * mix(1.0, 0.62 + 0.76 * tiny.b, close);
  vec3 sand = mix(vec3(0.44, 0.375, 0.265), vec3(0.54, 0.475, 0.355), mid.r) * (0.94 + 0.12 * big.g) * mix(1.0, 0.80 + 0.40 * tiny.b, close); sand *= 1.0 - 0.10 * close * (0.5 + 0.5 * sin((p.x * 0.8 + p.y * 0.6) * 9.0 + mid.r * 14.0));
  slab *= (0.90 + 0.20 * mid.g) * mix(1.0, 0.70 + 0.60 * tiny.b, close);
  slab *= 1.0 - close * 0.35 * (1.0 - smoothstep(0.01, 0.05, grain(p * 0.06, dx * 0.06, dy * 0.06).a)) * smoothstep(0.5, 0.6, big.g);
  vec3 made = mix(mix(slab, earth, dirt), grass * vec3(1.15, 1.05, 1.1), scrub * (0.55 + 0.4 * mix(0.6, smoothstep(0.35, 0.6, tiny.g), close)));
  made = mix(made, mix(grass, litter, floor1), smoothstep(0.35, 0.65, lawn + (mid.g - 0.5) * 0.5 * (1.0 - known))); made = mix(made, sand, sandy); made = mix(made, slab, paving * known);
  // From afar the photo is the ground; the map only takes out its odd greens and greys.
  vec3 steady = mix(shot, mix(made, shot, 0.6), known);
  s.alb = mix(made, steady, have * far);
  // Relief and rain follow what is seen: where the map has paving or sand, the dice for earth and grass say nothing. At the soft
  // edge of a mapped lawn they do, or it would end in a line of wet stone.
  float laid = bare * max(sandy, paving); scrub *= 1.0 - laid; dirt *= 1.0 - laid;
  float soft = max(lawn, scrub * 0.7);
  s.N = normalize(N + vec3(tiny.b - 0.5, tiny.g - 0.5, 0.0) * close * mix(0.12, 0.5, max(soft, sandy * 0.6)));
  if (soft < 0.5) wetten(s, p, dx, dy, -0.10 * max(sandy, dirt) - 5.0 * (1.0 - N.z)); else s.alb *= 1.0 - 0.3 * tone.w;
  return s;
}
Surf roof(vec3 P, vec3 N) {
  Surf s; s.N = N; s.h = vF.y * 0.1; s.ao = 1.0; s.sunk = 1.0; s.glow = vec3(0.0); s.f0 = 0.0; s.mirror = 0.0; s.rough = 0.9;
  vec2 p = P.xy, dx = dFdx(p), dy = dFdy(p); float fine = max(length(dx), length(dy)), green, have; uint seed = uint(vF.x + 0.5);
  vec3 shot = photo(p, dx, dy, green, have); if (N.z < 0.0) have = 0.0;   // an underside: no photo and no rain
  float r = rnd(seed, 61u, 0u), membrane = step(0.45, rnd(seed, 62u, 0u));
  vec4 big = grain(p * 0.03, dx * 0.03, dy * 0.03), mid = grain(p * 0.35, dx * 0.35, dy * 0.35), tiny = grain(p * 0.7, dx * 0.7, dy * 0.7);
  vec3 plain = mix(mix(vec3(0.15, 0.145, 0.14), vec3(0.30, 0.28, 0.25), r), mix(vec3(0.36), vec3(0.50, 0.49, 0.465), r), membrane);
  vec3 c = mix(plain, shot, have * 0.8);
  c *= 0.86 + 0.28 * big.r;
  float close = 1.0 - smoothstep(0.02, 0.3, fine), seam = max(bars(p.x, 0.0, 0.05, 3.0, abs(dx.x) + abs(dy.x)), bars(p.y, 0.0, 0.05, 15.0, abs(dx.y) + abs(dy.y)));
  c *= mix(1.0, membrane > 0.5 ? (1.0 - 0.22 * seam) * (0.93 + 0.14 * mid.g) : (0.5 + 1.0 * tiny.b) * (0.85 + 0.3 * mid.g), max(close, membrane * 0.6));
  s.alb = c; if (N.z > 0.0) wetten(s, p, dx, dy, 0.02);
  return s;
}
void main() {
  vec3 to = eye.xyz - vP; float dist = length(to); vec3 V = to / dist, N = dot(vN, vN) > 0.01 ? normalize(vN) : vec3(0.0, 0.0, 1.0), c;
  if (vKind == 3) c = facade(vP, N, V, vUv, vF, dist);
  else if (vKind == 6) c = water(vP, V, vEnd);
  else { Surf s; if (vKind == 1 || vKind == 5) s = road(vP, N); else if (vKind == 2) s = pavement(vP, N); else if (vKind == 4) s = roof(vP, N); else s = ground(vP, N); if (vKind != 4) underTrees(s, vP); c = shade(s, vP, V, N); }
  oC = finish(haze(c, V, dist));
}`;
