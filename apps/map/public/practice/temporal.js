// arxiviq.gaussian-clip/1 is self-contained JSON. Metadata labels are inert text.
// {format, duration, kind, source, license, records:[{p,v,q,s,color,opacity,t0,t1,fade?}]}
// Local east/up/south metres at t0, m/s, unit XYZW, principal standard deviations
// in metres, sRGB bytes, peak alpha and [t0,t1) in seconds. Fade is per edge.
const TemporalGS = (() => {
  "use strict";
  const compiled = new WeakMap();
  const header = ["format", "duration", "kind", "source", "license", "records"];
  const fields = ["p", "v", "q", "s", "color", "opacity", "t0", "t1", "fade"];
  const range = (n, lo, hi) => Number.isFinite(n) && n >= lo && n <= hi;
  const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  function check(ok, field) {
    if (!ok) throw new Error("Invalid Gaussian clip or view: " + field);
  }
  function shape(o, keys) {
    return o !== null && typeof o === "object" && !Array.isArray(o)
      && Object.keys(o).every(k => keys.includes(k))
      && keys.every(k => k === "fade" || Object.hasOwn(o, k));
  }
  function vector(a, size, lo, hi) {
    if (!Array.isArray(a) || a.length !== size) return false;
    for (let i = 0; i < size; i++) if (!range(a[i], lo, hi)) return false;
    return true;
  }
  function label(text, max) {
    return typeof text === "string" && text.length <= max && text.trim().length > 0
      && !/[<>\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]|\/\/|(?:javascript|data|file):/i.test(text);
  }

  // Columns of R(q) diag(s) factor the full 3D covariance as A Aᵀ.
  function axes(q, s) {
    const norm = Math.hypot(...q);
    check(Math.abs(norm - 1) <= 0.001, "unit quaternion");
    const [x, y, z, w] = q.map(n => n / norm);
    return [
      [1-2*(y*y+z*z), 2*(x*y+w*z), 2*(x*z-w*y)],
      [2*(x*y-w*z), 1-2*(x*x+z*z), 2*(y*z+w*x)],
      [2*(x*z+w*y), 2*(y*z-w*x), 1-2*(x*x+y*y)]
    ].map((axis, i) => axis.map(n => n*s[i]));
  }
  function prepare(record, duration, index) {
    check(shape(record, fields), "record " + index);
    const {p, v, s, q, color, opacity, t0, t1, fade = 0} = record;
    check(range(t0, 0, duration) && range(t1, 0, duration) && t0 < t1, "lifetime");
    check(range(fade, 0, (t1-t0)/2), "fade");
    check(vector(p, 3, -1e5, 1e5) && vector(v, 3, -1000, 1000)
      && p.every((n, j) => Math.abs(n + v[j]*(t1-t0)) <= 1e5), "motion");
    check(vector(q, 4, -1, 1) && vector(s, 3, 0.0001, 1000), "orientation or scale");
    check(vector(color, 3, 0, 255) && color.every(Number.isInteger), "color");
    check(range(opacity, 0, 1), "opacity");
    return {p:p.slice(), v:v.slice(), axes:axes(q,s), color:color.slice(), opacity, t0, t1, fade};
  }

  function compile(raw) {
    check(shape(raw, header) && raw.format === "arxiviq.gaussian-clip/1", "format");
    const {duration, kind, source, license, records} = raw;
    check(range(duration, 0, 600) && duration > 0, "duration");
    check(["authored", "synthetic", "captured"].includes(kind), "kind");
    check(label(source, 160) && label(license, 96), "source or license");
    check(Array.isArray(records) && records.length >= 1 && records.length <= 4096, "record count");
    const count = records.length;
    // A bit per record per bucket caps the visibility index at 64 KiB. Keep
    // boundary candidates and test the exact half-open interval at sample time.
    const bins = Math.min(128, Math.ceil(duration * 8));
    const bucket = t => Math.min(bins-1, Math.floor((t/duration)*bins));
    const active = Array.from({length:bins}, () => new Uint32Array(Math.ceil(count/32)));
    const points = [];
    for (let i = 0; i < count; i++) {
      const g = prepare(records[i], duration, i);
      points.push(g);
      const last = bucket(g.t1);
      for (let b = bucket(g.t0); b <= last; b++) active[b][i >>> 5] |= 1 << (i & 31);
    }
    const clip = Object.freeze({duration, count, source, license, kind});
    compiled.set(clip, {points, active, bucket});
    return clip;
  }

  function validateCamera(camera) {
    check(camera && typeof camera === "object", "camera");
    const {eye, right, up, forward, focal, cx, cy, width, height, near, far} = camera;
    check(vector(eye, 3, -1e6, 1e6), "eye");
    check([right, up, forward].every(d => vector(d, 3, -1.0001, 1.0001)
      && Math.abs(dot(d,d)-1) <= 1e-4)
      && Math.max(Math.abs(dot(right, up)), Math.abs(dot(right, forward)),
        Math.abs(dot(up, forward))) <= 1e-4, "camera basis");
    check(range(focal, 1e-6, 1e7) && range(cx, -1e6, 1e6) && range(cy, -1e6, 1e6)
      && range(width, 1, 65536) && range(height, 1, 65536)
      && range(near, 1e-4, 1e7) && range(far, near, 1e7) && far > near, "camera lens");
  }

  function ellipse(g, t, camera) {
    if (t < g.t0 || t >= g.t1 || !g.opacity) return;
    const dt = t - g.t0;
    const ramp = g.fade ? Math.min(1, dt/g.fade, (g.t1-t)/g.fade) : 1;
    const alpha = g.opacity * ramp*ramp*(3 - 2*ramp);
    if (!alpha) return;
    const {eye, right, up, forward, focal, cx, cy, width, height, near, far} = camera;
    const pos = g.p.map((n, i) => n + dt*g.v[i] - eye[i]);
    const z = dot(pos, forward);
    if (z < near || z > far) return;
    const u = dot(pos,right)/z, v = dot(pos,up)/z;
    const x = cx + focal*u, y = cy - focal*v;

    // Apply the perspective Jacobian to all axes including depth. The
    // screen's down-positive Y accounts for the minus sign on camera up.
    const dx = [], dy = [];
    for (const axis of g.axes) {
      const dz = dot(axis, forward);
      dx.push((focal/z) * (dot(axis,right) - u*dz));
      dy.push((focal/z) * (v*dz - dot(axis,up)));
    }
    const a = dot(dx,dx), b = dot(dx,dy), c = dot(dy,dy);
    const ex = 3*Math.sqrt(a), ey = 3*Math.sqrt(c);
    if (x+ex < 0 || x-ex > width || y+ey < 0 || y-ey > height) return;
    const rx = Math.sqrt((a+c + Math.hypot(a-c, 2*b))/2);
    // Product of the radii is the area factor |dx × dy|. This avoids
    // subtracting nearly equal eigenvalues for very thin projected ellipses.
    const ry = Math.hypot(dx[1]*dy[2]-dx[2]*dy[1], dx[2]*dy[0]-dx[0]*dy[2],
      dx[0]*dy[1]-dx[1]*dy[0]) / rx;
    const angle = Math.atan2(2*b, a-c)/2;
    return {x, y, z, rx, ry, angle, color:g.color.slice(), alpha};
  }

  function project(clip, timeSeconds, camera) {
    const data = compiled.get(clip);
    check(data, "compile the clip first");
    check(Number.isFinite(timeSeconds), "time");
    validateCamera(camera);
    if (timeSeconds < 0 || timeSeconds >= clip.duration) return [];
    const masks = data.active[data.bucket(timeSeconds)], result = [];
    for (let i = 0; i < masks.length; i++) {
      // Enumerate only the set bits, including bit 31 of a full word.
      for (let bits = masks[i]; bits; bits &= bits-1) {
        const index = 32*i + 31 - Math.clz32(bits & -bits);
        const e = ellipse(data.points[index], timeSeconds, camera);
        if (e) result.push(e);
      }
    }
    return result.sort((a, b) => b.z - a.z);
  }
  return Object.freeze({compile, project});
})();
if (typeof module !== "undefined" && module.exports) module.exports = TemporalGS;
