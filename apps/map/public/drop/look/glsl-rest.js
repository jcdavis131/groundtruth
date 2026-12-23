// Sky, stars, cars, people, lamps and the finishing of the picture.
import { FRAME, COMMON, LIGHT } from "./glsl-common.js";
export const SKY_VS = FRAME + `out vec3 vD; void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); vec4 q = ivp * vec4(p, 1.0, 1.0); vD = q.xyz / q.w - eye.xyz; gl_Position = vec4(p, 1.0, 1.0); }`;
export const SKY_FS = FRAME + COMMON + `
in vec3 vD; out vec4 oC;
float cover(vec2 p) {
  vec2 wind = vec2(0.8, 0.6) * eye.w * air.y * 0.00002;
  float a = textureLod(tNoise, p * 0.35 + wind, 1.0).r, b = textureLod(tNoise, p * 1.3 + wind * 1.6 + a * 0.08, 0.0).r, c = textureLod(tNoise, p * 4.7 + wind * 2.2, 0.0).g;
  float n = a * 0.58 + b * 0.29 + c * 0.13, edge = mix(0.74, 0.20, tone.z);
  return smoothstep(edge, edge + 0.22, n) * smoothstep(0.02, 0.12, tone.z);
}
void main() {
  vec3 d = normalize(vD); float up = max(d.z, 0.0);
  vec3 c = airLight(d) + nightAir(d);
  float thick = 0.0;
  if (tone.z > 0.02 && d.z > 0.005) {
    vec2 p = d.xy / (d.z + 0.10) * 0.33; thick = cover(p) * smoothstep(0.005, 0.10, d.z);
    float toSun = cover(p + sun.xy * 0.035), sil = pow(max(dot(d, light.xyz), 0.0), 8.0);
    vec3 day = lightCol.rgb / max(lightCol.a, 0.15) * (0.10 * (1.0 - 0.72 * toSun) + 0.16 * sil * (1.0 - thick)) * step(0.01, lightCol.a) + amb[4].rgb * 0.24;
    day = mix(day, grey.rgb * (0.95 - 0.4 * toSun), tone.z * tone.z);
    vec3 lampLit = air.z * vec3(0.016, 0.0125, 0.0105) * (0.5 + 0.8 * thick);
    c = mix(c, day + lampLit, thick * mix(0.92, 0.75, exp(-up * 6.0)));
  }
  float clear = 1.0 - thick * 0.97, px = fwidth(d.x) + fwidth(d.y) + fwidth(d.z);
  float cs = dot(d, sun.xyz), a = acos(min(cs, 1.0));
  if (cs > 0.99 && grey.a > 0.0) {
    float x = a / 0.00465, disc = (1.0 - smoothstep(1.0 - px / 0.00465 * 0.4, 1.0 + px / 0.00465 * 0.4, x)) * sqrt(max(1.0 - 0.6 * x * x, 0.3));
    c += lightCol.rgb / max(lightCol.a, 0.05) * grey.a * (24.0 * disc + 0.05 * exp(-a * 42.0)) * clear;
  }
  float cm = dot(d, moon.xyz);
  if (cm > 0.9995 && d.z > -0.01) {               // a ball lit by the real sun, so the lit side is right by itself
    float R = 0.00452; vec3 x = normalize(cross(moon.xyz, vec3(0.0, 0.0, 1.0) + 1e-4)), y = cross(x, moon.xyz);
    vec2 q = vec2(dot(d, x), dot(d, y)) / R; float r = length(q), disc = 1.0 - smoothstep(1.0 - px / R * 0.6, 1.0 + px / R * 0.6, r);
    vec3 n = normalize(x * q.x + y * q.y - moon.xyz * sqrt(max(1.0 - r * r, 0.0)));
    float day = smoothstep(-0.03, 0.12, dot(n, sun.xyz)), sea = 0.55 + 0.7 * textureLod(tNoise, q * 0.16 + 0.31, 0.0).r;
    c = mix(c, c + vec3(1.0, 0.95, 0.86) * sea * (day * mix(1.6, 0.9, tone.y) + 0.004), disc * clear);
  }
  if (cm > 0.98 && tone.y > 0.0) c += vec3(0.9, 0.95, 1.0) * tone.y * moon.w * clear * 0.012 * exp(-acos(min(cm, 1.0)) * 45.0);
  oC = finish(c);
}`;
export const STAR_VS = FRAME + `
layout(location = 0) in vec3 aDir; layout(location = 1) in vec2 aMag; out vec3 vC;
void main() {
  vec3 d = mat3(stars) * aDir; float up = max(d.z, 0.0);
  float air1 = 0.22 / max(up + 0.05, 0.04), m = aMag.x + air1, power = pow(10.0, -0.4 * (m - 1.0));
  float t = clamp((aMag.y + 0.35) / 2.0, 0.0, 1.0);
  vec3 col = t < 0.33 ? mix(vec3(0.62, 0.74, 1.0), vec3(0.95, 0.97, 1.0), t / 0.33) : mix(vec3(1.0, 0.97, 0.92), vec3(1.0, 0.68, 0.42), (t - 0.33) / 0.67);
  float size = clamp(2.6 - 0.42 * aMag.x, 1.1, 4.2) * max(1.0, screen.y / 900.0);
  vC = col * min(0.85 * pow(power, 0.62), 3.2) * tone.y * tone.y * (1.0 - tone.z * 0.97);
  gl_PointSize = size + 1.0; vec4 p = vp * vec4(eye.xyz + d * 1000.0, 1.0);
  gl_Position = d.z > -0.01 && lum1(vC) > 0.004 ? vec4(p.xy, p.w * 0.99999, p.w) : vec4(2.0, 2.0, 2.0, 1.0);
}`.replace("void main", "float lum1(vec3 c) { return dot(c, vec3(0.3333)); }\nvoid main");
export const STAR_FS = FRAME + COMMON + `in vec3 vC; out vec4 oC; void main() { float r = length(gl_PointCoord - 0.5) * 2.0; oC = finish(vC / tone.x * exp(-r * r * 3.2) * (1.0 - r * step(1.0, r))); }`;

export const MOVER_VS = FRAME + `
layout(location = 0) in vec3 aPos; layout(location = 1) in vec4 aNormal; layout(location = 2) in vec4 aCol; layout(location = 3) in vec2 aLimb;
layout(location = 4) in vec3 iPos; layout(location = 5) in vec3 iTurn; layout(location = 6) in vec4 iPaint; layout(location = 7) in float iPhase;
uniform float uAxle[8];
out vec3 vP; out vec3 vN; out vec4 vC; out vec3 vPaint; out vec4 vX;
mat2 turn(float a) { float s = sin(a), c = cos(a); return mat2(c, s, -s, c); }
void main() {
  vec3 p = aPos, n = aNormal.xyz; float kind = iTurn.z; int id = int(aLimb.x + 0.5);
  if (id > 0) {
    float a, y0 = 0.0;
    if (kind < 9.5) { a = -iPhase; y0 = uAxle[min(id, 7)]; }
    else { float s = sin(iPhase * 6.2831853); a = id == 1 ? s * 0.52 : id == 2 ? -s * 0.52 : id == 3 ? -s * 0.42 : id == 4 ? s * 0.42 : 0.0; }
    vec2 q = turn(a) * vec2(p.y - y0, p.z - aLimb.y); p.y = q.x + y0; p.z = q.y + aLimb.y; n.yz = turn(a) * n.yz;
  }
  if (kind > 9.5 && kind < 15.0) p.z += 0.022 * abs(cos(iPhase * 6.2831853)) * step(1e-4, abs(sin(iPhase * 6.2831853)));
  float local = p.z; vec3 lp = p, ln = n;
  p.yz = turn(iTurn.y) * p.yz; n.yz = turn(iTurn.y) * n.yz;
  mat2 h = turn(-iTurn.x); p.xy = h * p.xy; n.xy = h * n.xy;
  vP = p + iPos; vN = n; vC = aCol; vPaint = iPaint.rgb * iPaint.rgb; vX = vec4(max(local, 0.0), kind, iPhase == 0.0 && kind < 9.5 ? 0.0 : 1.0, lp.y);
#ifdef DEPTH
  gl_Position = sm * vec4(vP, 1.0);
#else
  gl_Position = vp * vec4(vP, 1.0);
#endif
}`;
export const MOVER_FS = FRAME + COMMON + LIGHT + `
in vec3 vP; in vec3 vN; in vec4 vC; in vec3 vPaint; in vec4 vX; out vec4 oC;
void main() {
  vec3 to = eye.xyz - vP; float dist = length(to); vec3 V = to / dist, N = dot(vN, vN) > 0.01 ? normalize(vN) : V; if (dot(N, V) < 0.0 && vX.y > 9.5) N = -N;
  float mat = floor(vC.a * 255.0 + 0.5); vec3 c = vC.rgb * vC.rgb;
  Surf s; s.N = N; s.h = vX.x; s.sunk = 1.0; s.glow = vec3(0.0); s.f0 = 0.0; s.mirror = 0.0; s.rough = 0.8; s.alb = c;
  s.ao = mix(0.45, 1.0, smoothstep(-0.1, 0.9, vX.x)) * (N.z < -0.3 && vX.x < 1.2 ? 0.35 : 1.0);
  if (mat > 227.0) { s.alb = vPaint * 0.92; s.f0 = 0.05; s.mirror = 1.0; s.rough = 0.16; s.alb *= 1.0 - 0.3 * exp(-vX.x * 5.0); }
  else if (mat > 175.0) { s.alb = vec3(0.012, 0.014, 0.016); s.f0 = 0.07; s.mirror = 1.0; s.rough = 0.08; }
  else if (mat > 125.0) { s.alb = max(c, vec3(0.018)); }
  else if (mat > 105.0) { s.alb = vec3(0.6); s.glow = vec3(1.0, 0.80, 0.55) * 5.5 * air.w; }
  else if (mat > 95.0) { s.alb = vec3(0.55); s.f0 = 0.06; s.mirror = 0.8; s.rough = 0.15; s.glow = vec3(1.0, 0.94, 0.82) * (0.08 + 5.5 * smoothstep(0.2, 0.95, -0.0 + abs(dot(N, V)))) * air.w * vX.z; }
  else if (mat > 70.0) { s.alb = vec3(0.34, 0.012, 0.010); s.f0 = 0.06; s.mirror = 0.6; s.rough = 0.2; s.glow = vec3(1.0, 0.035, 0.02) * 0.9 * air.w * vX.z; }
  else if (mat > 45.0) { }
  else if (mat > 35.0) { s.alb = lum(c) > 0.3 ? vPaint * min(lum(c) * 1.1, 1.0) : mix(c, vPaint, 0.12); s.rough = 0.95; }
  else { s.f0 = 0.04; s.mirror = 0.25; s.rough = 0.45; }
  oC = finish(haze(shade(s, vP, V, N), V, dist));
}`;
// A soft dark patch under each mover, and by night the light its lamps throw ahead.
export const BLOB_VS = FRAME + `
layout(location = 4) in vec3 iPos; layout(location = 5) in vec3 iTurn; layout(location = 7) in float iPhase; out vec2 vQ; flat out vec4 vS; out vec3 vP;
void main() {
  float k = iTurn.z; vec2 s = k < 0.5 ? vec2(0.92, 2.3) : k < 1.5 ? vec2(0.98, 2.4) : k < 2.5 ? vec2(1.02, 2.75) : k < 3.5 ? vec2(1.28, 6.0) : vec2(0.2, 0.17);
  float beam = k < 9.5 && iPhase != 0.0 && air.w > 0.0 ? air.w : 0.0;
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1); vec2 q = mix(vec2(-s.x - 0.6 - beam * 2.6, -s.y - 0.6), vec2(s.x + 0.6 + beam * 2.6, s.y + 0.6 + step(0.001, beam) * 24.0), c);
  vQ = q; vS = vec4(s, beam, k); float a = iTurn.x; vec2 w = vec2(q.x * cos(a) + q.y * sin(a), q.y * cos(a) - q.x * sin(a));
  vP = vec3(iPos.xy + w, iPos.z + q.y * sin(iTurn.y) + 0.03); gl_Position = vp * vec4(vP, 1.0); gl_Position.z -= 0.0006 * gl_Position.w + 0.0002;
}`;
export const BLOB_FS = FRAME + COMMON + `in vec2 vQ; flat in vec4 vS; in vec3 vP; out vec4 oC;
void main() {
  vec2 o = abs(vQ) - vS.xy + 0.25; float e = length(max(o, 0.0)) + min(max(o.x, o.y), 0.0), dark = (1.0 - smoothstep(-0.35, vS.w > 9.5 ? 0.3 : 0.75, e)) * (vS.w > 9.5 ? 0.45 : 0.82);
  float y = vQ.y - vS.y, beam = 0.0;
  if (vS.z > 0.0 && y > 0.0) { float w = 0.75 + y * 0.13; for (int k = -1; k <= 1; k += 2) { float x = (vQ.x - float(k) * vS.x * 0.72) / w; beam += exp(-x * x * 1.6); } beam *= vS.z * smoothstep(0.0, 2.5, y) * exp(-y * 0.12) * (1.0 - smoothstep(18.0, 24.0, y)) * 0.030; }
  float fade = exp(-distance(eye.xyz, vP) * air.x); vec4 l = finish(vec3(1.0, 0.95, 0.84) * beam * fade);
  oC = vec4(l.rgb, dark * fade);
}`;

export const FULL_VS = `out vec2 vU; void main() { vU = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0); gl_Position = vec4(vU * 2.0 - 1.0, 0.0, 1.0); }`;
const CODE = `
#ifdef HDR
#define DEC(c) (c)
#define ENC(c) (c)
#else
#define DEC(c) ((c) * (c) * 4.0)
#define ENC(c) sqrt(clamp(c, 0.0, 4.0) * 0.25)
#endif
`;
export const DOWN_FS = CODE + `uniform sampler2D tA; uniform vec4 uStep; in vec2 vU; out vec4 oC;   // uStep: texel, first pass, _
void main() {
  vec3 s = vec3(0.0); float all = 0.0;
  for (int k = 0; k < 4; k++) {
    vec3 c = DEC(textureLod(tA, vU + (vec2(k & 1, k >> 1) - 0.5) * 2.0 * uStep.xy, 0.0).rgb); float w = 1.0;
    if (uStep.z > 0.5) { float l = max(c.r, max(c.g, c.b)); w = 1.0 / (1.0 + l); c *= smoothstep(0.7, 2.2, l); }
    s += c * w; all += w;
  }
  oC = vec4(ENC(s / all), 1.0);
}`;
export const UP_FS = CODE + `uniform sampler2D tA, tB; uniform vec4 uStep; in vec2 vU; out vec4 oC;
void main() {
  vec3 s = vec3(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) s += DEC(textureLod(tA, vU + vec2(i, j) * uStep.xy, 0.0).rgb) * float((2 - abs(i)) * (2 - abs(j)));
  oC = vec4(ENC(s / 16.0 * uStep.z + DEC(textureLod(tB, vU, 0.0).rgb)), 1.0);
}`;
// AgX tone curve: Troy Sobotka's transform in the short polynomial form published by Benjamin Wrensch (MIT).
export const LAST_FS = CODE + `uniform sampler2D tA, tB; uniform vec4 uStep; in vec2 vU; out vec4 oC;   // uStep: texel, bloom, night
vec3 agx(vec3 v) {
  v = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104) * v;
  v = clamp((log2(max(v, 1e-6)) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 a = v * v, b = a * a;
  v = 15.5 * b * a - 40.14 * b * v + 31.96 * b - 6.868 * a * v + 0.4298 * a + 0.1191 * v - 0.00232;
  float l = dot(v, vec3(0.2126, 0.7152, 0.0722)); v = pow(max(v, 0.0), vec3(1.19)); v = l + (v - l) * 1.22;
  return mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116) * v;
}
vec3 at(vec2 u) { return agx(DEC(textureLod(tA, u, 0.0).rgb) + DEC(textureLod(tB, u, 0.0).rgb) * uStep.z); }
void main() {
  vec3 c;
#ifdef FXAA
  const vec3 L = vec3(0.299, 0.587, 0.114); vec2 t = uStep.xy;
  c = at(vU); vec3 n = at(vU + vec2(0.0, t.y)), s = at(vU - vec2(0.0, t.y)), e = at(vU + vec2(t.x, 0.0)), w = at(vU - vec2(t.x, 0.0));
  float lc = dot(c, L), ln = dot(n, L), ls = dot(s, L), le = dot(e, L), lw = dot(w, L), hi = max(lc, max(max(ln, ls), max(le, lw))), lo = min(lc, min(min(ln, ls), min(le, lw)));
  if (hi - lo > max(0.04, hi * 0.12)) { bool flat1 = abs(ln + ls - 2.0 * lc) > abs(le + lw - 2.0 * lc); float k = 0.5 * smoothstep(0.0, 1.0, abs((ln + ls + le + lw) * 0.25 - lc) / (hi - lo) * 1.6); c = mix(c, flat1 ? (abs(ln - lc) > abs(ls - lc) ? n : s) : (abs(le - lc) > abs(lw - lc) ? e : w), k); }
#else
  c = at(vU);
#endif
  vec2 q = vU - 0.5; c *= 1.0 - 0.32 * dot(q, q);
  float g = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  oC = vec4(c + (g - 0.5) / 255.0, 1.0);
}`;
