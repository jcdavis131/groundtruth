// Water, mapped ground cover, trees, traffic signals and mapped lamps.
import { FRAME, COMMON, LIGHT } from "./glsl-common.js";

/** Goes into the surface program: ground pictures of one cell, and water. */
export const GROUND = `
uniform sampler2D tCover, tCrown, tWave, tTown; uniform vec2 uWild;   // uWild: cover shown, crowns shown
vec2 cellUv(vec2 p) { vec2 span = uBox.zw - uBox.xy; return vec2((p.x - uBox.x) / span.x, (uBox.w - p.y) / span.y); }
// Grass, wood floor, sand, paved. The picture has 4 m squares: they are read a little beside the place, by a wandering
// amount, and cut by the grain, so an edge runs as edges do and not in steps.
vec4 coverAt(vec2 p, float fine, vec4 mid, vec4 tiny) {
  if (uWild.x <= 0.0) return vec4(0.0);
  vec2 q = p + (vec2(mid.r, mid.g) - 0.5) * 6.0 + (vec2(tiny.g, tiny.r) - 0.5) * 1.6;
  vec4 c = textureLod(tCover, cellUv(q), max(0.0, log2(max(fine, 0.01) / 4.0)));
  // What people laid keeps a clean edge: read in place, without the wandering.
  c.a = textureLod(tCover, cellUv(p + (vec2(mid.r, mid.g) - 0.5) * 0.8), max(0.0, log2(max(fine, 0.01) / 4.0))).a;
  float w = 0.10 + min(fine * 0.05, 0.4);
  return smoothstep(0.46 - w, 0.46 + w, c + ((tiny.b - 0.5) * 0.24 + (mid.b - 0.5) * 0.10) * vec4(1.0, 1.0, 1.0, 0.35)) * uWild.x;
}
// How much of the ground some 150 m around lies under roofs. The outer spots of the picture lie on the edges of the block.
float roofedAt(vec2 p) { return textureLod(tTown, (cellUv(p) * 63.0 + 0.5) / 64.0, 0.0).r; }
float crownOver(vec2 p) {
  if (uWild.y <= 0.0) return 0.0;
  vec2 u = cellUv(p); return textureLod(tCrown, u, 0.0).r * step(0.0, min(min(u.x, u.y), min(1.0 - u.x, 1.0 - u.y)));
}
// Under trees: less sky, and beyond the reach of the shadow map a soft shadow of the crowns towards the sun.
void underTrees(inout Surf s, vec3 P) {
  if (uWild.y <= 0.0) return;
  s.ao *= 1.0 - 0.42 * crownOver(P.xy);
  if (light.z < 0.02) return;
  vec2 q = abs((sm * vec4(P, 1.0)).xy); float out1 = light.w > 0.5 ? smoothstep(0.9, 0.99, max(q.x, q.y)) : 1.0;
  if (out1 > 0.0) s.sunk *= 1.0 - 0.78 * out1 * crownOver(P.xy + light.xy / light.z * min(5.0, 30.0 * light.z));
}
vec3 swell(vec2 p, vec2 dx, vec2 dy, float turn, float size, float speed, float amp, inout float hidden) {
  float c = cos(turn), s = sin(turn); mat2 M = mat2(c, -s, s, c); float k = 1.0 / size;
  vec4 t = textureGrad(tWave, M * p * k - vec2(speed * wave.x * k, 0.0), M * dx * k, M * dy * k);
  vec2 g = (t.rg - 0.502) * 2.0 * amp; hidden += max(t.a * amp * amp - dot(g, g), 0.0);
  return vec3(g * M, t.b);
}
// What the water mirrors: sky, or the first roof the mirrored look runs into, or the bank it is heading for.
vec3 mirrored(vec3 R, vec3 P, float shore, vec2 toShore, float blur) {
  vec3 s = skyFast(normalize(vec3(R.xy, max(R.z, 0.004)))); float flat1 = max(length(R.xy), 1e-3), el = R.z / flat1; vec2 d = R.xy / flat1;
  float hit = 0.0, t = 7.0, soft = 0.02 + blur * 0.5, where = 0.0;
  for (int i = 0; i < 7; i++) { float top = (cityAt(P.xy + d * t).x + 1.0) / t, h = smoothstep(-soft, soft, top - el) * step(1.5, top * t); where = mix(where, t, h * (1.0 - hit)); hit = max(hit, h); t *= 1.62; }
  float n = textureLod(tNoise, vec2(atan(d.y, d.x) * 1.9 + P.x * 0.003, 0.37 + P.y * 0.002), 1.0).g;
  vec3 wall = bounce.rgb * (0.45 + 0.8 * n) * 1.25;
  if (tone.y > 0.0) {
    vec3 warm = mix(vec3(1.0, 0.70, 0.40), vec3(0.85, 0.92, 1.0), step(0.62, n)); float c1 = textureLod(tNoise, vec2(atan(d.y, d.x) * 5.1 + P.x * 0.004, 0.77), 0.0).g;
    wall += warm * tone.y * 0.085 * smoothstep(0.52, 0.78, c1);
    float smear = 0.0; if (el > 0.01) for (int i = 0; i < 5; i++) { vec2 q = P.xy + d * min((lampAt.w + 1.5) / (el * (0.6 + 0.22 * float(i))), 150.0), u = (q - lampAt.xy) * lampAt.z; if (all(greaterThan(u, vec2(0.01))) && all(lessThan(u, vec2(0.99)))) smear += pow(textureLod(tLamps, u, 0.0).b * 1.4, 6.0); }
    s += vec3(1.0, 0.78, 0.50) * min(smear, 3.0) * 0.11 * air.w;
  }
  s = mix(s, wall, hit * 0.92);
  float facing = dot(d, toShore), run = shore / max(facing, 0.05), bank = (2.2 + 3.0 * n) / max(run, 0.5);
  vec3 green = vec3(0.045, 0.055, 0.028) / PI * (amb[4].rgb * 0.8 + lightCol.rgb * 0.35);
  return mix(s, green, (1.0 - hit) * smoothstep(0.05, 0.35, facing) * smoothstep(-soft, soft, bank - el) * 0.85);
}
vec3 water(vec3 P, vec3 V, float shore) {
  vec2 p = P.xy, dx = dFdx(p), dy = dFdy(p), gs = vec2(dFdx(shore), dFdy(shore)); float fine = max(length(dx), length(dy)), hidden = 0.0, det = dx.x * dy.y - dx.y * dy.x;
  vec2 toShore = abs(det) > 1e-9 ? -vec2(gs.x * dy.y - gs.y * dx.y, gs.y * dx.x - gs.x * dy.x) / det : vec2(0.0); toShore /= max(length(toShore), 1e-3);
  float lee = mix(0.45, 1.0, smoothstep(0.0, 9.0, shore)), a = wave.y * lee, turn = atan(wind.y, wind.x);
  // Patches of rougher and smoother water, as gusts leave them.
  float gust = textureLod(tNoise, p * 0.0031 - wind.xy * wave.x * 0.0012, 0.0).r; a *= 0.65 + 0.7 * gust;
  vec3 w1 = swell(p, dx, dy, turn + 0.25, 43.0, 1.9, a * 0.62, hidden), w2 = swell(p, dx, dy, turn - 0.55, 13.7, 1.15, a, hidden), w3 = swell(p, dx, dy, turn + 0.95, 4.3, 0.65, a * 0.95, hidden);
  vec2 slope = w1.xy + w2.xy + w3.xy;
  if (tone.w > 0.0) {                              // rain: rings that open and fade
    float near = 1.0 - smoothstep(0.02, 0.10, fine);
    if (near > 0.0) for (int k = 0; k < 2; k++) {
      vec2 g = p / 0.55 + float(k) * 0.47, id = floor(g); uint h = hsh(uint(int(id.x) + 70000), uint(int(id.y) + 70000), uint(k) + 3u);
      float t = wave.x * 0.9 + rnd(h, 1u, 0u); uint again = uint(int(floor(t))); vec2 o = fract(g) - 0.25 - 0.5 * vec2(rnd(h, again, 2u), rnd(h, again, 3u)); float r = length(o), ring = r - fract(t) * 0.42;
      slope += o / max(r, 0.02) * sin(ring * 60.0) * exp(-ring * ring * 900.0) * (1.0 - fract(t)) * 0.45 * near * tone.w * step(rnd(h, again, 4u), 0.55);
    }
    hidden += 0.010 * tone.w * (1.0 - near * 0.7);
  }
  vec3 N = normalize(vec3(-slope, 1.0)); float sigma = sqrt(hidden + 0.0006), nv = clamp(dot(N, V), 0.015, 1.0);
  float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0 * exp(-2.69 * sigma)) / (1.0 + 22.7 * pow(sigma, 1.5));
  vec3 R = reflect(-V, N); R.z = abs(R.z) + sigma * 0.45; R = normalize(R);
  float sh = lit(P, vec3(0.0, 0.0, 1.0), 0.5), deep = 1.0 - exp(-shore / 7.0); vec3 Ll, lamp = lampLight(P, 0.0, Ll);
  vec4 g1 = grain(p * 0.13, dx * 0.13, dy * 0.13), g2 = grain(p * 0.55 + wind.xy * wave.x * 0.02, dx * 0.55, dy * 0.55);
  vec3 body = mix(vec3(0.115, 0.110, 0.070), vec3(0.018, 0.040, 0.040), deep) * (0.88 + 0.24 * g1.r); body = mix(body * 0.75, body, smoothstep(0.0, 0.8, shore));
  float edge = shore + (g1.g - 0.5) * 1.6 + (g2.r - 0.5) * 0.9 + 0.22 * sin(wave.x * 0.7 + g1.r * 9.0), foam = (1.0 - smoothstep(-0.1, 1.3, edge)) * smoothstep(0.32, 0.85, g2.g + 0.25 * w3.z) * (0.20 + 1.6 * wave.y) * (1.0 - smoothstep(0.4, 2.5, fine));
  vec3 e = ambient(vec3(0.0, 0.0, 1.0)) + nightAir(vec3(0.0, 0.0, 0.3)) * 2.2 + lightCol.rgb * sat(light.z) * sh + lamp * 0.6;
  vec3 c = mix(body, vec3(0.62), clamp(foam, 0.0, 0.7)) / PI * e * (1.0 - F);
  c += F * mirrored(R, P, shore, toShore, sigma) * (1.0 - foam * 0.6);
  float rough = sqrt(clamp(1.41 * sqrt(hidden + 0.0011), 0.03, 0.6)); vec3 H = normalize(V + light.xyz); float FH = 0.02 + 0.98 * pow(1.0 - sat(dot(V, H)), 5.0);
  c += lightCol.rgb * sh * sat(light.z * 4.0) * FH * min(ggx(N, V, light.xyz, rough), 260.0) * max(dot(N, light.xyz), 0.0);
  c += lamp * (0.02 + 0.98 * pow(1.0 - sat(dot(V, normalize(V + Ll))), 5.0)) * min(ggx(N, V, Ll, max(rough, 0.25)), 20.0) * 0.5;
  return c;
}
`;

const TREE = `
uint seedOf(vec3 p) { return hsh(uint(int(floor(p.x * 8.0)) + 1000000), uint(int(floor(p.y * 8.0)) + 1000000), 77u); }
// Metres the wind pushes a point at height z (0 foot, 1 top) of a tree.
vec3 sway(vec3 at, float high, float z, uint seed) {
  float t = wave.x, o = float(seed & 1023u) * 0.0061, lull = 0.55 + 0.45 * sin(t * 0.23 + dot(at.xy, wind.xy) * 0.02), k = wind.z * high * z * sqrt(max(z, 0.0));
  float slow = 0.6 + 0.7 * sin(t * (1.1 + 0.3 * sin(o)) + o * 5.0) * lull, side = 0.35 * sin(t * 1.7 + o * 9.0) * lull;
  return vec3(wind.xy * slow + vec2(-wind.y, wind.x) * side, 0.0) * k;
}
// 0 inside the ring where whole models stand, 1 beyond it.
float beyond(vec3 foot) { return smoothstep(trees.x - trees.y, trees.x, distance(foot, eye.xyz)); }
`;
const LEAF = `
float mesh1() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }
// The engine's paint is the leaf colour. Without a hue of its own it only lightens or darkens the model's green.
vec3 leafTint(vec3 paint, vec3 own) { float hi = max(paint.r, max(paint.g, paint.b)), lo = min(paint.r, min(paint.g, paint.b)); return hi < 0.02 ? own : hi - lo < 0.05 ? own * (0.6 + 0.4 * hi) : paint * paint; }
vec3 leafLight(vec3 alb, vec3 N, vec3 V, vec3 P, float h, float ao, float leaf) {
  vec3 near = cityAt(P.xy); float open = 1.0 / (1.0 + max(near.y - h, 0.0) / 13.0), nl = dot(N, light.xyz), sh = lightCol.a > 0.0 ? lit(P + light.xyz * 0.25, light.xyz, h) : 0.0;
  vec3 e = mix(ambient(N), amb[4].rgb * 0.7, 0.35) * mix(0.25, 1.0, open) + bounce.rgb * (1.0 - open) * 1.4; e = e * ao + nightAir(vec3(0.0, 0.0, 0.3)) * 2.0 * ao;
  vec3 Ll, lamp = lampLight(P, h, Ll); float glow = pow(sat(dot(-V, light.xyz)), 4.0);
  // Sun on the near side, and what comes through the leaves from the far side, yellower.
  vec3 c = alb / PI * (e + lightCol.rgb * sh * sat(nl * 0.8 + 0.2 * leaf) * mix(1.0, 0.45 + 0.55 * ao, leaf) + lamp * 0.6 * sat(dot(N, Ll) * 0.8 + 0.2) * mix(1.0, ao, leaf));
  c += leaf * alb * vec3(1.35, 1.40, 0.42) / PI * lightCol.rgb * mix(0.35, 1.0, sh) * (0.16 * sat(0.6 - nl) + 0.75 * glow) * ao;
  c += leaf * alb * vec3(1.1, 1.15, 0.6) / PI * lamp * 0.12 * ao * sat(0.5 - dot(N, Ll));
  float sheen = pow(1.0 - sat(abs(dot(N, V))), 4.0); return c + leaf * sheen * 0.015 * (amb[4].rgb / PI + lightCol.rgb * sh * 0.3) * (1.0 + 2.0 * tone.w);
}
`;
const INSTANCE = `layout(location = 4) in vec3 iPos; layout(location = 5) in vec3 iTurn; layout(location = 6) in vec4 iPaint; layout(location = 7) in float iWide;
`;
/** A whole tree near the eye; with BAKE, the same tree drawn once from the side, from halfway up and from above, for the cards. */
export const TREE_VS = FRAME + COMMON + TREE + `
layout(location = 0) in vec3 aPos; layout(location = 1) in vec4 aNormal; layout(location = 2) in vec4 aCol; layout(location = 3) in vec2 aUv;
#ifndef BAKE
` + INSTANCE + `
#endif
uniform vec4 uView;       // BAKE: sine and cosine of the look down, half width, half height
out vec3 vP; out vec3 vN; out vec4 vC; out vec2 vUv; flat out vec3 vPaint; flat out float vFade; out vec3 vX;
void main() {
  vC = aCol; vUv = aUv; float r = length(aPos.xy);
  vX = vec3(aPos.z, mix(0.42, 1.0, smoothstep(0.15, 1.0, max(r, aPos.z * aPos.z))), 0.0);
#ifdef BAKE
  vec3 right = vec3(1.0, 0.0, 0.0), up = vec3(0.0, uView.x, uView.y), to = vec3(0.0, -uView.y, uView.x), c = aPos - vec3(0.0, 0.0, 0.5);
  vP = aPos; vN = vec3(dot(aNormal.xyz, right), dot(aNormal.xyz, up), dot(aNormal.xyz, to)); vPaint = vec3(0.0); vFade = 0.0;
  gl_Position = vec4(dot(c, right) / uView.z, dot(c, up) / uView.w, -dot(c, to) / 2.5, 1.0);
#else
  uint seed = seedOf(iPos); float s = sin(iTurn.x), k = cos(iTurn.x), high = iTurn.y; vec3 p = aPos * vec3(iWide, iWide, high), n = aNormal.xyz / vec3(iWide, iWide, high);
  p.xy = vec2(p.x * k + p.y * s, p.y * k - p.x * s); n.xy = vec2(n.x * k + n.y * s, n.y * k - n.x * s);
  p += sway(iPos, high, aPos.z, seed); int mat = int(aCol.a * 255.0 + 0.5);
  if (mat == 31) p += vec3(sin(wave.x * 5.1 + aPos.x * 19.0), cos(wave.x * 4.3 + aPos.y * 23.0), sin(wave.x * 6.1 + aPos.z * 29.0)) * 0.35 * wind.z * iWide;
  vP = p + iPos; vN = n; vPaint = iPaint.rgb; vFade = beyond(iPos); vX.z = p.z;
  gl_Position = vFade < 1.0 ? vp * vec4(vP, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
#endif
}`;
export const TREE_FS = FRAME + COMMON + LIGHT + TREE + LEAF + `
in vec3 vP; in vec3 vN; in vec4 vC; in vec2 vUv; flat in vec3 vPaint; flat in float vFade; in vec3 vX;
uniform highp sampler2DArray tLeaf; uniform float uKind;
#ifdef BAKE
layout(location = 0) out vec4 oC; layout(location = 1) out vec4 oN;
#else
out vec4 oC;
#endif
void main() {
  int mat = int(vC.a * 255.0 + 0.5); bool leaf = mat > 25 && mat < 36; vec3 N = normalize(dot(vN, vN) > 1e-9 ? vN : vec3(0.0, 0.0, 1.0)); float a = 1.0, shadeOf = 1.0, ao = vX.y;
  if (mat == 31) { vec4 t = texture(tLeaf, vec3(vUv, uKind > 30.5 ? 1.0 : 0.0)); a = t.a; shadeOf = 0.62 + 0.55 * t.r;
#ifndef BAKE
    // A spray seen along its edge would be a dark blade.
    vec3 face = cross(dFdx(vP), dFdy(vP)); a *= smoothstep(0.06, 0.26, abs(dot(normalize(face + 1e-12), normalize(eye.xyz - vP))));
#endif
  }
  else if (leaf && uKind < 31.5) { ao *= 0.72; shadeOf = 0.72; }
#ifdef BAKE
  if (a < 0.45) discard;
  oC = vec4(shadeOf * 0.7, leaf ? 1.0 : 0.0, leaf ? ao : 0.8, 1.0); oN = vec4(N * 0.5 + 0.5, 1.0);
#else
  if (mesh1() < vFade) discard;
#ifdef COVERAGE
  a = sat((a - 0.42) / max(fwidth(a), 0.02) + 0.5); if (a < 0.05) discard;
#else
  if (a < 0.45) discard;
#endif
  vec3 to = eye.xyz - vP; float dist = length(to); vec3 V = to / dist, own = vC.rgb * vC.rgb; if (!leaf || uKind > 31.5) N = dot(N, V) < 0.0 ? -N : N;
  float grainy = textureLod(tNoise, vec2(atan(N.y, N.x) * 0.8, vP.z * 0.35), 0.0).b; vec3 alb = leaf ? leafTint(vPaint, own) * shadeOf : mix(own, vec3(lum(own)), 0.45) * (0.5 + 1.1 * grainy);
  oC = finish(haze(leafLight(alb, N, V, vP, max(vX.z, 0.0), ao, leaf ? 1.0 : 0.0), V, dist)); oC.a = a;
#endif
}`;
/** A tree further off: one card turned to the eye (or, for shadows, to the light) showing the baked views. No vertices of its own. */
export const CARD_VS = FRAME + COMMON + TREE + INSTANCE + `
uniform vec4 uCards[3]; out vec2 vAt; out vec3 vP; flat out vec4 vHalf; flat out vec3 vMix; flat out vec3 vR; flat out vec3 vU; flat out vec3 vT; flat out vec3 vPaint; flat out vec4 vBase;
void main() {
  uint seed = seedOf(iPos); float high = iTurn.y, dist = distance(iPos, eye.xyz), far = distance(iPos.xy, eye.xy);
  // Far trees thin out on machines that need it; each goes by shrinking, none by popping.
  float keep = mix(1.0, wind.w, smoothstep(50.0, 240.0, far)), size = keep > 0.995 ? 1.0 : sat((keep - rnd(seed, 5u, 0u)) / 0.08); size *= 1.0 - smoothstep(trees.z * 0.88, trees.z, far);
  float shown = beyond(iPos); vec3 scale1 = vec3(iWide, iWide, high);
#ifdef DEPTH
  vec3 to = light.xyz; shown = 1.0;
#else
  vec3 to = eye.xyz - (iPos + vec3(0.0, 0.0, high * 0.5));
#endif
  vec3 d = normalize(to / scale1); if (length(d.xy) < 0.02) d = normalize(vec3(0.02, 0.0, d.z));
  float sn = clamp(d.z, -0.3, 1.0), cs = sqrt(1.0 - sn * sn); vec3 R = vec3(-d.y, d.x, 0.0) / length(d.xy), U = cross(d, R); vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  float e = asin(clamp(d.z, 0.0, 1.0)) / (PI * 0.25), first = e < 1.0 ? 0.0 : 1.0; vec4 A = uCards[int(first)], B = uCards[int(first) + 1]; float m = smoothstep(0.35, 0.65, e - first);
  float halfUp = max(m < 1.0 ? A.w : 0.0, m > 0.0 ? B.w : 0.0); vec3 q = (R * c.x * A.z + U * c.y * halfUp) * size, p = (vec3(0.0, 0.0, 0.5 * size) + q) * scale1; float z = 0.5 + q.z;
  vAt = vec2(c.x * ((seed & 1u) == 0u ? 1.0 : -1.0), c.y * halfUp); vHalf = vec4(A.w, B.w, 0.0, 0.0); vMix = vec3((iTurn.z - 30.0) * 3.0 + first, m, shown);
  // The card stands a little towards the eye at the crown, or its lower half would sink into rising ground.
  vP = iPos + p + sway(iPos, high, clamp(z, 0.0, 1.0), seed); vR = R / scale1 * ((seed & 1u) == 0u ? 1.0 : -1.0); vU = U / scale1; vT = d / scale1; vPaint = iPaint.rgb; vBase = vec4(iPos.z, high, float(seed & 255u) / 255.0, iWide);
#ifdef DEPTH
  gl_Position = size > 0.0 ? sm * vec4(vP, 1.0) : vec4(2.0, 2.0, 2.0, 1.0); gl_Position.z = max(gl_Position.z, -0.999);
#else
  gl_Position = size > 0.0 && shown > 0.0 ? vp * vec4(vP, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
#endif
}`;
const CARD = `
in vec2 vAt; in vec3 vP; flat in vec4 vHalf; flat in vec3 vMix; flat in vec3 vR; flat in vec3 vU; flat in vec3 vT; flat in vec3 vPaint; flat in vec4 vBase; out vec4 oC;
uniform highp sampler2DArray tCard, tCardN;
void read(out vec4 c, out vec4 n) {
  vec2 a = vec2(vAt.x, vAt.y / vHalf.x) * 0.5 + 0.5, b = vec2(vAt.x, vAt.y / vHalf.y) * 0.5 + 0.5; float ia = a.y >= 0.0 && a.y <= 1.0 ? 1.0 - vMix.y : 0.0, ib = b.y >= 0.0 && b.y <= 1.0 ? vMix.y : 0.0;
  c = texture(tCard, vec3(a, vMix.x)) * ia + texture(tCard, vec3(b, vMix.x + 1.0)) * ib; n = texture(tCardN, vec3(a, vMix.x)) * ia + texture(tCardN, vec3(b, vMix.x + 1.0)) * ib;
}
`;
export const CARD_DEPTH_FS = FRAME + COMMON + CARD + `void main() { vec4 c, n; read(c, n); if (c.a < 0.45) discard; oC = vec4(1.0); }`;
export const CARD_FS = FRAME + COMMON + LIGHT + TREE + LEAF + CARD + `
void main() {
  if (mesh1() >= vMix.z) discard;
  vec4 c, n; read(c, n);
#ifdef COVERAGE
  float a = sat((c.a - 0.40) * 2.6 + 0.35) * step(0.08, c.a); if (a < 0.05) discard;
#else
  float a = 1.0; if (c.a < 0.38) discard;
#endif
  c.rgb /= max(c.a, 0.05); vec3 q = n.rgb / max(n.a, 0.05) * 2.0 - 1.0, N = normalize(vR * q.x + vU * q.y + vT * q.z + 1e-5), to = eye.xyz - vP; float dist = length(to); vec3 V = to / dist;
  vec3 alb = mix(vec3(0.115, 0.085, 0.060), leafTint(vPaint, vec3(0.052, 0.088, 0.022)) * c.r / 0.7, c.g);
  // Each crown its own depth of colour: a row of the same tree is what gives cards away.
  alb *= 0.86 + 0.28 * vBase.z;
  oC = finish(haze(leafLight(alb, N, V, vP + V * vBase.w * 0.6 * c.g, max(vP.z - vBase.x, 0.0), c.b, c.g), V, dist)); oC.a = a;
}`;

/** Traffic signals and mapped lamps, in metres. */
export const PROP_VS = FRAME + `
layout(location = 0) in vec3 aPos; layout(location = 1) in vec4 aNormal; layout(location = 2) in vec4 aCol;
` + INSTANCE + `
uniform float uReach; out vec3 vP; out vec3 vN; out vec4 vC; out float vH; flat out vec3 vOn;
// Green 0 to 20 s, amber to 23, red to 50; the other group 25 s later. Cars keep to the same clock.
vec3 lampsOn(float t) { return t < 20.0 ? vec3(0.0, 0.0, 1.0) : t < 23.0 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0); }
void main() {
  float s = sin(iTurn.x), k = cos(iTurn.x); vec3 p = aPos * vec3(iWide, iWide, iTurn.y), n = aNormal.xyz;
  p.xy = vec2(p.x * k + p.y * s, p.y * k - p.x * s); n.xy = vec2(n.x * k + n.y * s, n.y * k - n.x * s);
  float group = floor(iPaint.r * 255.0 + 0.5), t = mod(eye.w + floor(iPaint.g * 255.0 + 0.5) * 0.5 + 25.0 * group, 50.0); vOn = lampsOn(t);
  vP = p + iPos; vN = n; vC = aCol; vH = p.z; gl_Position = distance(iPos.xy, eye.xy) < uReach ? vp * vec4(vP, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
#ifdef DEPTH
  gl_Position = sm * vec4(vP, 1.0);
#endif
}`;
export const PROP_FS = FRAME + COMMON + LIGHT + `
in vec3 vP; in vec3 vN; in vec4 vC; in float vH; flat in vec3 vOn; out vec4 oC;
void main() {
  vec3 to = eye.xyz - vP; float dist = length(to); vec3 V = to / dist, N = dot(vN, vN) > 0.01 ? normalize(vN) : V; if (dot(N, V) < 0.0) N = -N;
  int mat = int(vC.a * 255.0 + 0.5); Surf s; s.N = N; s.h = max(vH, 0.0); s.sunk = 1.0; s.glow = vec3(0.0); s.f0 = 0.04; s.mirror = 0.25; s.rough = 0.45; s.alb = vC.rgb * vC.rgb; s.ao = mix(0.5, 1.0, smoothstep(-0.1, 0.9, vH));
  if (mat >= 80 && mat <= 82) {
    float on = vOn[mat - 80]; vec3 c = mat == 80 ? vec3(1.0, 0.045, 0.02) : mat == 81 ? vec3(1.0, 0.42, 0.02) : vec3(0.03, 1.0, 0.42);
    s.alb = c * 0.05; s.f0 = 0.05; s.rough = 0.25; s.mirror = 0.4;
    // Set against the exposure, so that a lamp reads the same by day and burns by night.
    s.glow = c * on * mix(1.5, 4.2, tone.y) / tone.x;
  } else if (mat >= 90 && mat <= 112) { s.alb = vec3(0.6); s.glow = vec3(1.0, 0.80, 0.55) * 5.5 * air.w; }
  oC = finish(haze(shade(s, vP, V, N), V, dist));
}`;
