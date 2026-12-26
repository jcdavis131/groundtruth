// Mini-map (desktop): the mapped streets, buildings, water and green areas of the cells
// already loaded for the 3D view, north up, with the player at the centre. Nothing here
// is fetched for the map alone and nothing is invented: a place with no mapped streets
// shows an empty map with the player on it.

const text = new TextDecoder();
const ROAD_W = { motorway: 5, trunk: 4.5, primary: 4.5, secondary: 3.5, tertiary: 3, residential: 2.5, unclassified: 2.5, living_street: 2 };
// All solid: neighbouring cells both send what lies on their edge, and twice the same must look like once.
const [STREET, WATER, BUILDING, GREEN] = ["#e4dfd2", "#4a7fa8", "#57544d", "#33452e"];
const AREA = { water: WATER, sand: "#57503c", paved: "#2e2f33" };

/** Roads, water, areas and buildings from one cell reply (the same bytes the engine reads), each with the box around it. A reply that cannot be read is an empty map. */
export function mapFeatures(bytes) {
  try {
    const parsed = JSON.parse(text.decode(bytes));
    const scene = parsed?.data ?? parsed;
    const boxed = (kind, pts) => {
      let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of pts) [west, south, east, north] = [Math.min(west, x), Math.min(south, y), Math.max(east, x), Math.max(north, y)];
      return { kind, pts, west, south, east, north };
    };
    const lines = (list) => (Array.isArray(list) ? list : [])
      .filter((r) => Array.isArray(r?.coordinates) && r.coordinates.length > 1)
      .map((r) => boxed((r.highway ?? r.kind ?? "").replace("_link", ""), r.coordinates));
    const rings = (list) => (Array.isArray(list) ? list : [])
      .flatMap((b) => (Array.isArray(b?.rings) ? b.rings.filter((pts) => pts.length > 2).map((pts) => boxed(b.kind, pts)) : []));
    return { roads: lines(scene.roads), water: lines(scene.lines), areas: rings(scene.areas), buildings: rings(scene.buildings) };
  } catch {
    return { roads: [], water: [], areas: [], buildings: [] };
  }
}

/**
 * Draws `cells` (mapFeatures results) around lat/lon. `radiusM` is half the map's width
 * in metres; `facing` is degrees clockwise from north. Returns how many features drew.
 */
export function drawMinimap(ctx, { width, height, lat, lon, facing = 0, radiusM = 250, cells = [] }) {
  const scale = width / (2 * radiusM);
  const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
  const px = ([lo]) => width / 2 + (lo - lon) * kx * scale;
  const py = ([, la]) => height / 2 - (la - lat) * 110_540 * scale;
  const [spanX, spanY] = [radiusM / kx, (radiusM * height) / width / 110_540];
  let drew = 0;
  /** Calls `paint` for each feature of that name that reaches into the map, with its path laid. */
  const each = (name, paint) => {
    for (const cell of cells) for (const f of cell[name]) {
      if (f.east < lon - spanX || f.west > lon + spanX || f.north < lat - spanY || f.south > lat + spanY) continue;
      ctx.beginPath();
      for (const p of f.pts) ctx.lineTo(px(p), py(p));
      paint(f);
      drew++;
    }
  };

  ctx.fillStyle = "#1a1b1d";
  ctx.fillRect(0, 0, width, height);
  each("areas", (f) => { ctx.fillStyle = AREA[f.kind] ?? GREEN; ctx.fill(); });
  ctx.fillStyle = BUILDING;
  each("buildings", () => ctx.fill());
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = WATER;
  ctx.lineWidth = 3;
  each("water", () => ctx.stroke());
  // Streets last: they are what one looks for.
  ctx.strokeStyle = STREET;
  each("roads", (f) => { ctx.lineWidth = ROAD_W[f.kind] ?? 1.6; ctx.stroke(); });

  // North, then the player: an amber arrow turned to the facing, ringed so it reads over roads.
  ctx.fillStyle = "#e9e4d8";
  ctx.font = `600 ${Math.round(width / 16)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText("N", width - width / 15, width / 12);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((facing * Math.PI) / 180);
  const u = width / 176;
  ctx.beginPath();
  ctx.moveTo(0, -9 * u);
  ctx.lineTo(6 * u, 7 * u);
  ctx.lineTo(0, 3.5 * u);
  ctx.lineTo(-6 * u, 7 * u);
  ctx.closePath();
  ctx.fillStyle = "#ffb454";
  ctx.strokeStyle = "#161719";
  ctx.lineWidth = 1.5 * u;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  return drew;
}
