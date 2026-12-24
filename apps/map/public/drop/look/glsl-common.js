// Shared by every program: the per-frame block, noise, sky lookup, light and air.
export const FRAME = `
layout(std140) uniform Frame {
  mat4 vp; mat4 ivp; mat4 sm; mat4 stars;
  vec4 eye;       // w time
  vec4 sun;       // w altitude
  vec4 light;     // towards the light that casts shadows; w 1 when the shadow map is usable
  vec4 lightCol;  // w share that gets through the cloud, 0 when no light
  vec4 moon;      // w lit fraction
  vec4 amb[6];    // light on faces towards +x -x +y -y +z -z
  vec4 tone;      // exposure, night 0..1, cloud, wet
  vec4 air;       // haze per metre, wind, city glow, lamps on 0..1
  vec4 city;      // corner x, y, 1/size, shown
  vec4 lampAt;    // corner x, y, 1/size, lamp height
  vec4 screen;    // w, h, 1/w, 1/h
  vec4 bounce;    // light thrown back by the street
  vec4 grey;      // overcast brightness; w 1 when the light is the sun
  vec4 wave;      // clock for water and leaves, wave steepness, _, _
  vec4 wind;      // way it blows x, y; sway of a tree's top as a share of its height; share of far trees drawn
  vec4 trees;     // whole models up to, blend over, cards up to (metres)
};
uniform sampler2D tNoise, tSky, tCity, tLamps;
const float PI = 3.14159265;
`;
export const COMMON = `
uint hsh(uint a, uint b, uint c) { a = a * 0x9E3779B1u ^ b * 0x85EBCA77u ^ c * 0xC2B2AE3Du; a ^= a >> 15; a *= 0x2C1B3C6Du; a ^= a >> 12; a *= 0x297A2D39u; return a ^ (a >> 15); }
float rnd(uint a, uint b, uint c) { return float(hsh(a, b, c) >> 8) / 16777216.0; }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float sat(float x) { return clamp(x, 0.0, 1.0); }

vec3 airLight(vec3 d) {
  float ca = dot(normalize(d.xy + 1e-6), normalize(sun.xy + 1e-6));
  float v = 0.5 + 0.5 * sqrt(asin(clamp(d.z, 0.0, 1.0)) / (PI * 0.5));
  return textureLod(tSky, vec2((acos(clamp(ca, -1.0, 1.0)) / PI * 95.0 + 0.5) / 96.0, clamp(v, 0.508, 0.992)), 0.0).rgb;
}
vec3 nightAir(vec3 d) {
  float low = exp(-max(d.z, 0.0) * 3.5);
  return air.z * (vec3(0.017, 0.0125, 0.0095) * low + vec3(0.0022, 0.0030, 0.0056)) * (1.0 + 0.5 * tone.z) + lightCol.rgb * tone.y * 0.006;
}
// Sky without drawn clouds: for reflections and haze.
vec3 skyFast(vec3 d) {
  float c = tone.z * tone.z;
  return mix(airLight(d), grey.rgb * (0.75 + 0.35 * max(d.z, 0.0)), c * 0.92) + nightAir(d);
}
float roofHeight(float c) { return c * c * 500.0; }
vec3 cityAt(vec2 p) {
  vec2 u = (p - city.xy) * city.z;
  if (any(lessThan(u, vec2(0.002))) || any(greaterThan(u, vec2(0.998)))) return vec3(0.0);
  vec3 c = textureLod(tCity, u, 0.0).rgb;
  return vec3(roofHeight(c.r), roofHeight(c.g), c.b);
}
vec3 haze(vec3 c, vec3 toEye, float dist) {
  vec3 d = -toEye;
  vec3 a = skyFast(normalize(vec3(d.xy, max(d.z, 0.0) * 0.5 + 0.03)));
  float t = exp(-dist * air.x);
  return mix(a, c, t);
}
vec4 finish(vec3 c) {
  c = min(c * tone.x, vec3(60.0));
#ifdef HDR
  return vec4(c, 1.0);
#else
  return vec4(sqrt(min(c, vec3(4.0)) * 0.25), 1.0);
#endif
}
`;
export const LIGHT = `
uniform highp sampler2DShadow tShadow;
float farShadow(vec3 P, float h, float t0) {
  float run = length(light.xy), rise = light.z / max(run, 1e-3), s = 1.0, t = t0;
  if (light.z < 0.01) return 0.0;
  vec2 d = light.xy / max(run, 1e-3);
  for (int i = 0; i < FAR_STEPS; i++) {
    float top = cityAt(P.xy + d * t).x;
    s = min(s, smoothstep(-1.5 - t * 0.03, 1.5, h + t * rise - top));
    t *= FAR_GROW;
  }
  return s;
}
float lit(vec3 P, vec3 N, float h) {
  if (lightCol.a <= 0.0 || dot(N, light.xyz) <= 0.0) return 0.0;
  float inside = 0.0, near = 1.0;
  if (light.w > 0.5) {
    vec3 q = (sm * vec4(P + N * 0.09 + light.xyz * 0.03, 1.0)).xyz;
    inside = 1.0 - smoothstep(0.9, 0.99, max(abs(q.x), abs(q.y)));
    if (inside > 0.0) {
      q = q * 0.5 + 0.5;
#if PCF == 1
      near = texture(tShadow, q);
#else
      const float o = 1.25 / SHADOW_SIZE; near = 0.0;
      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) near += texture(tShadow, q + vec3(vec2(i, j) * o, 0.0));
      near /= 9.0;
#endif
    }
  }
  float far = farShadow(P + N * 3.0, h, inside > 0.99 ? 55.0 : 3.0);
  return min(mix(1.0, near, inside), far);
}
vec3 ambient(vec3 N) {
  vec3 n = N * N;
  return n.x * amb[N.x > 0.0 ? 0 : 1].rgb + n.y * amb[N.y > 0.0 ? 2 : 3].rgb + n.z * amb[N.z > 0.0 ? 4 : 5].rgb;
}
// Lamp light arriving at P, h metres above the street, and the way to it.
vec3 lampLight(vec3 P, float h, out vec3 L) {
  vec2 u = (P.xy - lampAt.xy) * lampAt.z;
  L = vec3(0.0, 0.0, 1.0);
  if (air.w <= 0.0 || any(lessThan(u, vec2(0.01))) || any(greaterThan(u, vec2(0.99)))) return vec3(0.0);
  vec3 m = textureLod(tLamps, u, 0.0).rgb;
  L = normalize(vec3((m.rg - 0.5) * 50.0, max(lampAt.w - h, 0.4)));
  return vec3(1.0, 0.80, 0.56) * (m.b * 1.5 * air.w * (1.0 - smoothstep(lampAt.w - 2.0, lampAt.w + 5.0, h) * 0.94));
}
vec3 skyline(vec3 R, vec3 P, float h, bool wet1) {           // what a pane or a puddle sees: sky over the roofs across the street
  vec3 s = skyFast(normalize(vec3(R.xy, max(R.z, 0.004))));
  float az = atan(R.y, R.x), mean = cityAt(P.xy + normalize(R.xy + 1e-5) * 22.0).y;
  float n = textureLod(tNoise, vec2(floor(az * 9.0 + P.x * 0.02) * 0.137, 0.37), 0.0).g;
  float top = (mean * (0.6 + 1.5 * n) - h) / 26.0, el = R.z / max(length(R.xy), 1e-3);
  vec3 wall = bounce.rgb * (0.35 + 0.8 * n) * (0.8 + 0.2 * step(0.4, fract(el * 7.0 + n * 3.0)));
  float smear = 0.0;
  if (tone.y > 0.0) {
    // Windows over there, soft; on wet ground they run together into upright streaks.
    float c1 = textureLod(tNoise, vec2(az * 1.7 + P.x * 0.004, 0.77), 1.0).g, row = 0.5 + 0.5 * sin(el * 40.0);
    wall += mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.92, 1.0), n) * tone.y * (wet1 ? 0.045 * smoothstep(0.52, 0.80, c1) * exp(-max(el, 0.0) * 1.6) : 0.05 * smoothstep(0.56, 0.66, c1) * smoothstep(0.35, 0.65, row));
    if (wet1 && el > 0.02) {                      // the real lamps: where the mirrored look reaches lamp height
      vec2 along = R.xy / length(R.xy);
      for (int i = 0; i < 4; i++) {
        vec2 q = P.xy + along * min((lampAt.w - h) / (el * (0.62 + 0.26 * float(i))), 110.0), u = (q - lampAt.xy) * lampAt.z;
        if (all(greaterThan(u, vec2(0.01))) && all(lessThan(u, vec2(0.99)))) smear += pow(textureLod(tLamps, u, 0.0).b * 1.45, 9.0);
      }
    }
  }
  vec3 seenLamp = vec3(1.0, 0.78, 0.50) * min(smear, 3.0) * 0.16 * air.w;
  return mix(s, wall, (1.0 - smoothstep(top - 0.03, top + 0.03, el)) * step(0.001, mean)) + seenLamp;
}
struct Surf { vec3 alb; vec3 N; float rough; float f0; float mirror; float ao; float sunk; float h; vec3 glow; };
float ggx(vec3 N, vec3 V, vec3 L, float r) {
  vec3 H = normalize(V + L); float a = r * r, nh = sat(dot(N, H)), d = nh * nh * (a * a - 1.0) + 1.0, lh = max(dot(L, H), 0.1);
  return a * a / (PI * d * d) / (4.0 * lh * lh * (r + 0.5));
}
vec3 shade(Surf s, vec3 P, vec3 V, vec3 Ng) {
  vec3 near = cityAt(P.xy + Ng.xy * 2.5);
  float open = 1.0 / (1.0 + max(near.y - s.h, 0.0) / 13.0);
  if (Ng.z > 0.6) s.ao *= 1.0 - 0.45 * near.z * step(s.h, 0.5);
  vec3 e = ambient(s.N) * mix(0.22, 1.0, open) + bounce.rgb * (1.0 - open) * 1.6;
  e = e * s.ao + nightAir(vec3(0.0, 0.0, 0.3)) * 2.2 * s.ao;
  float sh = lit(P, Ng, s.h) * s.sunk, nl = sat(dot(s.N, light.xyz));
  vec3 Ll, lamp = lampLight(P + Ng * 0.4, s.h, Ll);
  vec3 c = s.alb / PI * (e + lightCol.rgb * nl * sh + lamp * sat(dot(s.N, Ll)) * mix(0.6, 1.0, s.ao));
  if (s.f0 > 0.0) {
    float fres = s.f0 + (1.0 - s.f0) * pow(1.0 - sat(dot(s.N, V)), 5.0) * (1.0 - 0.8 * s.rough);
    c += s.f0 * lightCol.rgb * nl * sh * min(ggx(s.N, V, light.xyz, s.rough), 400.0);
    c += fres * lamp * sat(dot(s.N, Ll)) * min(ggx(s.N, V, Ll, s.rough), 30.0);
    if (s.mirror > 0.0) c += fres * s.mirror * skyline(reflect(-V, s.N), P, s.h, Ng.z > 0.7 && s.h < 0.5);
  }
  return c + s.glow;
}
`;
