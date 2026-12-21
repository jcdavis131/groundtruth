// Local simulation only. The exported subset does not encode all legal access,
// restrictions or road elevations. Never use these paths for navigation.
const AtlasGraph = (() => {
  "use strict";

  const DEG = Math.PI * 6371008.8 / 180;
  const check = (ok, what) => {
    if (!ok) throw new Error("Unsupported or invalid map: " + what);
  };
  const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
  const range = (n, lo, hi) => Number.isFinite(n) && n >= lo && n <= hi;
  const list = (a, min, max) => Array.isArray(a) && a.length >= min && a.length <= max;
  const geo = (lon, lat) => range(lon, -180, 180) && range(lat, -90, 90);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const directions = new Set(["forward", "reverse", "backward", "both"]);

  // A binary min-heap. Equal estimates break ties by OSM node ID.
  function less(a, b) {
    return a.f < b.f || (a.f === b.f && a.node.id < b.node.id);
  }

  function push(queue, item) {
    let i = queue.length;
    while (i) {
      const p = (i - 1) >> 1;
      if (!less(item, queue[p])) break;
      queue[i] = queue[p];
      i = p;
    }
    queue[i] = item;
  }

  function pop(queue) {
    const first = queue[0], last = queue.pop();
    if (queue.length) {
      let i = 0;
      while (i * 2 + 1 < queue.length) {
        let j = i * 2 + 1;
        if (j + 1 < queue.length && less(queue[j + 1], queue[j])) j++;
        if (!less(queue[j], last)) break;
        queue[i] = queue[j];
        i = j;
      }
      queue[i] = last;
    }
    return first;
  }

  // A* with a consistent straight-line lower bound in the same projection.
  function shortest(edges, start, end, reused) {
    if (!edges.has(start) || !edges.has(end)) return null;
    const queue = [], cost = new Map([[start, 0]]), parent = new Map();
    push(queue, { node: start, g: 0, f: distance(start, end) });
    while (queue.length) {
      const { node, g } = pop(queue);
      if (g !== cost.get(node)) continue;
      if (node === end) {
        const path = [];
        for (let n = end; n; n = parent.get(n)) path.push(n);
        return path.reverse();
      }
      for (const [v, length] of edges.get(node)) {
        // The optional second search charges 2× on the first path. The
        // straight-line heuristic remains admissible with this surcharge.
        const next = g + length * (reused?.get(node) === v ? 2 : 1);
        if (next >= (cost.get(v) ?? Infinity)) continue;
        cost.set(v, next);
        parent.set(v, node);
        push(queue, { node: v, g: next, f: next + distance(v, end) });
      }
    }
    return null;
  }

  function build(raw) {
    check(object(raw), "expected an exported world or scene");
    const frame = raw.schema === "arxiviq.live-world/1";
    const scene = frame ? raw.scene : raw;
    check(object(scene) && scene.schema === "arxiviq.scene/2", "expected arxiviq.scene/2 with road geometry");
    const { origin, radiusM } = scene;
    check(object(origin) && geo(origin.lon, origin.lat) && Math.abs(origin.lat) <= 85, "origin");
    check(range(radiusM, 250, 1500), "local radius");
    const matches = p => object(p) && p.lon === origin.lon && p.lat === origin.lat;
    if (frame) {
      check(matches(raw.region) && raw.region.radiusM === radiusM, "world and scene extents differ");
      const p = raw.projection;
      check(p && p.kind === "local-enu" && p.units === "m" && p.nativeAxes === "east/up/-north", "world coordinate system");
    }

    const lon0 = origin.lon, lat0 = origin.lat;
    const east = DEG * Math.cos(lat0 * Math.PI / 180);
    function project(lon, lat) {
      check(geo(lon, lat), "longitude or latitude");
      return { x: (lon - lon0) * east, z: (lat0 - lat) * DEG };
    }
    function unproject(x, z) {
      check(Number.isFinite(x) && Number.isFinite(z), "local position");
      const lon = lon0 + x / east, lat = lat0 - z / DEG;
      check(geo(lon, lat), "position outside geographic limits");
      return { lon, lat };
    }

    // OSM ways may extend past the query box. Allow bounded overhang while
    // rejecting distant geometry and antimeridian-spanning coordinates.
    const span = Math.max(4000, radiusM * 5);
    function point(c) {
      check(list(c, 2, 2), "coordinate pair");
      const p = project(c[0], c[1]);
      check(Math.abs(p.x) <= span && Math.abs(p.z) <= span, "geometry outside local area");
      return p;
    }
    function box(bounds) {
      check(list(bounds, 4, 4), "bounding box");
      const [w, s, e, n] = bounds;
      check(w < lon0 && lon0 < e && s < lat0 && lat0 < n, "bounding box around origin");
      const nw = point([w, n]), se = point([e, s]);
      check(se.x - nw.x > 0.1 && se.z - nw.z > 0.1, "empty bounding box");
      return [nw, se];
    }
    box(scene.bbox);

    let height = () => null;
    const t = scene.terrain;
    if (t != null) {
      check(object(t) && t.schema === "arxiviq.terrain/1", "terrain schema");
      check(["ready", "partial", "stale", "unavailable"].includes(t.status) &&
        t.verticalDatum === "NAVD88", "terrain status or datum");
      check((t.grid == null) === (t.status === "unavailable"), "terrain availability");
      if (t.grid != null) {
        check(object(t.grid) && matches(t.origin) && t.radiusM === radiusM, "terrain extent");
        const { width: w, height: h, elevationsM: data, bbox } = t.grid;
        check(Number.isInteger(w) && Number.isInteger(h) && range(w, 2, 129) && range(h, 2, 129), "terrain dimensions");
        check(list(data, w * h, w * h), "terrain sample count");
        for (const v of data) check(v === null || range(v, -12000, 12000), "terrain elevation");
        const [nw, se] = box(bbox);
        // North-first raster of bare-earth elevations. Missing contributors
        // remain unknown. Never manufacture a height for an off-grid point.
        height = (x, z) => {
          if (!range(x, nw.x, se.x) || !range(z, nw.z, se.z)) return null;
          if (t.status === "unavailable") return null;
          // Mirror Groundtruth sampleTerrain. Bounds are sample centres.
          // The two faces split along the NW–SE diagonal of each cell.
          const snap = f => Math.abs(f - Math.round(f)) <= 1e-9 ? Math.round(f) : f;
          const col = snap((x - nw.x) * (w - 1) / (se.x - nw.x));
          const row = snap((z - nw.z) * (h - 1) / (se.z - nw.z));
          const i = Math.floor(col), j = Math.floor(row);
          const u = col - i, v = row - j;
          const a = data[j * w + i], b = data[j * w + Math.ceil(col)];
          const c = data[Math.ceil(row) * w + i], d = data[Math.ceil(row) * w + Math.ceil(col)];
          if (a === null || b === null || c === null || d === null) return null;
          return u >= v ? a * (1 - u) + b * (u - v) + d * v
                        : a * (1 - v) + d * u + c * (v - u);
        };
      }
    }

    check(list(scene.roads, 1, 10000), "road count");
    check(list(scene.buildings, 0, 15000), "building count");
    let budget = 150000;
    const byId = new Map(), edges = new Map(), roads = [], buildings = [];
    for (const way of scene.roads) {
      check(object(way) && list(way.coordinates, 2, 10000), "road coordinates");
      const { nodeIds, coordinates, highway, oneway, widthM } = way;
      check(list(nodeIds, coordinates.length, coordinates.length), "road node count");
      check((budget -= coordinates.length) >= 0, "too many vertices");
      check(directions.has(oneway), "unknown road direction");
      check(typeof highway === "string" && /^[a-z][a-z0-9_-]{0,47}$/.test(highway), "road class");
      check(widthM == null || range(widthM, 0.01, 250), "road width");
      // Match Atlas surface driving. The elevation grid cannot place decks
      // or tunnel floors, so keep those edges out of the routing graph.
      if (way.bridge || way.tunnel || (way.level != null && way.level !== 0)) continue;
      const points = [];
      for (let i = 0; i < coordinates.length; i++) {
        const id = nodeIds[i], p = point(coordinates[i]);
        check(Number.isSafeInteger(id) && id > 0, "road node ID");
        const [lon, lat] = coordinates[i];
        let node = byId.get(id);
        if (node) {
          check(node.lon === lon && node.lat === lat, "conflicting locations for a road node");
        } else {
          node = { id, ...p, lon, lat, h: height(p.x, p.z) };
          byId.set(id, node);
          edges.set(node, new Map());
        }
        if (i) {
          const prev = points[i - 1], length = distance(prev, node);
          check(length > 0 && length <= span, "road segment length");
          if (oneway === "both" || oneway === "forward") edges.get(prev).set(node, length);
          if (oneway !== "forward") edges.get(node).set(prev, length);
        }
        points.push(node);
      }
      roads.push({ points, highway, oneway, widthM: widthM ?? null });
    }

    for (const item of scene.buildings) {
      check(object(item) && list(item.rings, 1, 1) && list(item.rings[0], 4, 10000), "single building outline");
      const outline = item.rings[0];
      check((budget -= outline.length) >= 0, "too many vertices");
      check(item.heightM == null || range(item.heightM, 0, 2000), "building height");
      const points = outline.map(point);
      check(distance(points[0], points[points.length - 1]) === 0, "open building outline");
      buildings.push({ points, heightM: item.heightM ?? null });
    }

    const nodes = [...byId.values()];
    check(nodes.length > 1, "no surface roads");
    function nearest(x, z) {
      check(Number.isFinite(x) && Number.isFinite(z), "point to snap");
      let best = null, min = Infinity;
      for (const n of nodes) {
        const d = (n.x - x) ** 2 + (n.z - z) ** 2;
        if (d < min || (d === min && (!best || n.id < best.id))) {
          min = d;
          best = n;
        }
      }
      return best;
    }
    return { scene, nodes, roads, buildings, nearest, project, unproject, height,
      route: (start, end) => shortest(edges, start, end),
      alternative(points) {
        if (!points || points.length < 2) return null;
        const used = new Map();
        for (let i = 1; i < points.length; i++) used.set(points[i - 1], points[i]);
        const alt = shortest(edges, points[0], points.at(-1), used);
        if (!alt || (alt.length === points.length && alt.every((v, i) => points[i] === v))) return null;
        return alt;
      } };
  }
  return { build };
})();
if (typeof module !== "undefined" && module.exports) module.exports = AtlasGraph;
