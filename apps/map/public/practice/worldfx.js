// Practice effects live on a flat local plane. They never change the route,
// terrain samples, simulation or score. Callers loop at runSeconds % clip.duration.
const WorldFX = (() => {
  "use strict";
  const gs = typeof module !== "undefined" && module.exports ? require("./temporal.js") : TemporalGS;
  const frame = Object.freeze({
    schema:"arxiviq.world-effects/1", axes:"east/up/south", units:"m",
    timeBase:"run-seconds", datum:"practice-plane"
  });
  const fields = [...Object.keys(frame), "origin", "clip"];
  const limit = 2 * 1024 * 1024;
  const exact = (o, keys) => o !== null && typeof o === "object" && !Array.isArray(o)
    && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
  const geographic = o => Number.isFinite(o?.lon) && Math.abs(o.lon) <= 180
    && Number.isFinite(o?.lat) && Math.abs(o.lat) <= 90;
  // Include the last floating-point rounding step at the tolerance boundary.
  const same = (a,b) => Math.abs(a-b) <= 1e-6 + Number.EPSILON*Math.max(1, Math.abs(b));
  function originOf(graph) {
    if (graph === null) return null;
    const o = graph?.scene?.origin;
    if (!geographic(o)) throw Error("The active map needs a valid origin.");
    return {lon:o.lon, lat:o.lat};
  }

  function read(manifest, graph) {
    if (!exact(manifest, fields) || !Object.keys(frame).every(k => manifest[k] === frame[k]))
      throw Error("Expected an arxiviq.world-effects/1 file in metres on the practice plane.");
    const expected = originOf(graph), actual = manifest.origin;
    const matches = expected === null ? actual === null
      : exact(actual, ["lon","lat"]) && geographic(actual)
        && same(actual.lon, expected.lon) && same(actual.lat, expected.lat);
    if (!matches)
      throw Error("The effects origin does not match the active map or harbor.");
    return gs.compile(manifest.clip);
  }

  async function load(file, graph) {
    if (!Number.isSafeInteger(file?.size) || file.size < 1 || file.size > limit || typeof file.text !== "function")
      throw Error("Choose a nonempty effects JSON file up to 2 MiB.");
    const text = await file.text();
    if (typeof text !== "string" || text.length > limit ||
        (text.length > limit/3 && new TextEncoder().encode(text).byteLength > limit))
      throw Error("The effects file exceeds 2 MiB.");
    let manifest;
    try { manifest = JSON.parse(text); }
    catch { throw Error("The effects file contains invalid JSON."); }
    return read(manifest, graph);
  }

  function demo(graph, path) {
    const origin = originOf(graph), records = [];
    if (typeof path?.at !== "function" || !Number.isFinite(path.length) || path.length < 15)
      throw Error("Choose a practice route to place the lights.");
    const duration = 4, offset = graph === null ? 8 : 5;
    for (let d = 15, gate = 0; d <= Math.min(path.length, 1000); d += 40, gate++) {
      const {x, z, angle} = path.at(d);
      if (![x,z,angle].every(Number.isFinite)) throw Error("Invalid position on the practice route.");
      for (const side of [-1,1]) {
        const east = x - side*offset*Math.sin(angle), south = z + side*offset*Math.cos(angle);
        // Match the slalom buoys. Positive route normal points right.
        const tint = side > 0 ? [79,255,200] : [255,176,70];
        function light(y, speed, s, opacity, t0 = 0, t1 = duration, fade = 0) {
          records.push({p:[east,y,south], v:[0,speed,0], q:[0,0,0,1], s,
            color:tint.slice(), opacity, t0, t1, fade});
        }
        // Stable foot and glow remain visible across the seam. The moving
        // lights fade out before wrap and restart slightly later at each gate.
        light(0.14, 0, [0.86,0.26,0.86], 0.45);
        light(0.47, 0, [0.20,0.42,0.20], 0.95);
        for (let pulse = 0; pulse < 3; pulse++) {
          const t0 = pulse*1.25 + (gate%5)*0.08;
          light(0.32, 2.1, [0.44,0.65,0.44], 0.38, t0, t0+1.15, 0.32);
          light(0.32, 2.1, [0.15,0.28,0.15], 1, t0, t0+1.15, 0.32);
        }
      }
    }
    return {...frame, origin, clip:{
      format:"arxiviq.gaussian-clip/1", duration, kind:"synthetic", records,
      source:"arXivIQ practice lights", license:"Local practice preview only. Retain any underlying map attribution."
    }};
  }
  return Object.freeze({demo, read, load});
})();
if (typeof module !== "undefined" && module.exports) module.exports = WorldFX;
