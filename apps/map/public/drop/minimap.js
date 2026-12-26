// Mini-map (desktop): the mapped streets, buildings, water and green areas of the cells
// already loaded for the 3D view, north up, with the player at the centre. Nothing here
// is fetched for the map alone and nothing is invented: a place with no mapped streets
// shows an empty map with the player on it.

const text = new TextDecoder();
const ROAD_W = { motorway: 5, trunk: 4.5, primary: 4.5, secondary: 3.5, tertiary: 3, residential: 2.5, unclassified: 2.5, living_street: 2 };
// All solid: neighbouring cells both send what lies on their edge, and twice the same must look like once.
const [GROUND, STREET, WATER, BUILDING, GREEN] = ["#1a1b1d", "#e4dfd2", "#4a7fa8", "#57544d", "#33452e"];
const LAND = { sand: "#57503c", paved: "#2e2f33" };

/** `parts` with the box around them, in degrees. */
function boxed(kind, parts) {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const pts of parts) for (const [x, y] of pts) [west, south, east, north] = [Math.min(west, x), Math.min(south, y), Math.max(east, x), Math.max(north, y)];
  return { kind, parts, west, south, east, north };
}
const meet = (a, b) => a.west <= b.east && a.east >= b.west && a.south <= b.north && a.north >= b.south;

/** Roads, water, areas and buildings from one cell reply (the same bytes the engine reads). A shape that cannot be read is left out; a reply that cannot be read is an empty map. */
export function mapFeatures(bytes) {
  const map = { roads: [], rivers: [], water: [], land: [], buildings: [], west: Infinity, south: Infinity, east: -Infinity, north: -Infinity };
  let scene = null;
  try {
    scene = JSON.parse(text.decode(bytes));
    scene = scene?.data ?? scene;
  } catch { /* an empty map */ }
  // Nothing in a reply may throw here or at painting: this runs in the loop that draws the city.
  const list = (of) => (Array.isArray(of) ? of : []);
  const word = (name) => (typeof name === "string" ? name : "");
  const good = (pts, least) => Array.isArray(pts) && pts.length >= least && pts.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  const lines = (of) => list(of).filter((l) => good(l?.coordinates, 2)).map((l) => boxed(word(l.highway ?? l.kind).replace("_link", ""), [l.coordinates]));
  const rings = (of) => list(of).filter((a) => list(a?.rings).length && a.rings.every((pts) => good(pts, 3))).map((a) => boxed(word(a.kind), a.rings));
  // The engine leaves streets under the ground out, too.
  map.roads = lines(list(scene?.roads).filter((r) => !r?.tunnel));
  map.rivers = lines(scene?.lines);
  map.buildings = rings(scene?.buildings);
  for (const area of rings(scene?.areas)) map[area.kind === "water" ? "water" : "land"].push(area);
  for (const f of [map.roads, map.rivers, map.water, map.land, map.buildings].flat()) [map.west, map.south, map.east, map.north] = [Math.min(map.west, f.west), Math.min(map.south, f.south), Math.max(map.east, f.east), Math.max(map.north, f.north)];
  return map;
}

const TILE = 128; // pixels
const KEEP = 64; // tiles

/** One square of the map, from pixel x, y on; `box` is its place on earth; `kx` and `ky` are pixels for a degree. */
function paintTile(ctx, { x, y, box }, kx, ky, cells) {
  /** Calls `paint` for each feature of that name that reaches into the square, with its path laid. */
  const each = (name, paint) => {
    for (const cell of cells) for (const f of cell[name]) {
      if (!meet(f, box)) continue;
      ctx.beginPath();
      for (const pts of f.parts) {
        ctx.moveTo(pts[0][0] * kx - x, pts[0][1] * ky - y);
        for (const p of pts) ctx.lineTo(p[0] * kx - x, p[1] * ky - y);
      }
      paint(f);
    }
  };
  ctx.fillStyle = GROUND;
  ctx.fillRect(0, 0, TILE, TILE);
  // "evenodd": an inner ring is an island in the water or the yard of a house.
  each("land", (f) => { ctx.fillStyle = LAND[f.kind] ?? GREEN; ctx.fill("evenodd"); });
  ctx.fillStyle = WATER;
  each("water", () => ctx.fill("evenodd"));
  ctx.fillStyle = BUILDING;
  each("buildings", () => ctx.fill("evenodd"));
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = WATER;
  ctx.lineWidth = 3;
  each("rivers", () => ctx.stroke());
  // Streets last: they are what one looks for.
  ctx.strokeStyle = STREET;
  each("roads", (f) => { ctx.lineWidth = ROAD_W[f.kind] ?? 1.6; ctx.stroke(); });
}

/** North, and the player: an amber arrow turned to the facing. Both ringed, so that they read over streets. */
function paintMarks(ctx, width, height, facing) {
  const u = width / 176;
  ctx.lineJoin = "round";
  ctx.strokeStyle = GROUND;
  ctx.lineWidth = 4 * u;
  ctx.fillStyle = "#e9e4d8";
  ctx.font = `600 ${Math.round(width / 16)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.strokeText("N", width - width / 15, width / 12);
  ctx.fillText("N", width - width / 15, width / 12);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((facing * Math.PI) / 180);
  ctx.beginPath();
  ctx.moveTo(0, -9 * u);
  ctx.lineTo(6 * u, 7 * u);
  ctx.lineTo(0, 3.5 * u);
  ctx.lineTo(-6 * u, 7 * u);
  ctx.closePath();
  ctx.fillStyle = "#ffb454";
  ctx.lineWidth = 1.5 * u;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * The map on `canvas`: a function that shows `cells` (mapFeatures results) around lat/lon.
 * `radiusM` is half the map's width in metres; `facing` is degrees clockwise from north.
 * The city is painted once, in tiles, and then only moved, a few tiles in one call, so that
 * the game does not stumble. Returns how many tiles it `painted` and how many are still `behind`: then call again soon.
 */
export function createMinimap(canvas) {
  const { width, height } = canvas;
  const tiles = new Map();
  let ctx = null;
  /** The step of latitude, and the scale, of the tiles on the screen. */
  let on = { row: NaN, scale: 0 };

  return ({ lat, lon, facing, radiusM, cells }) => {
    ctx ??= canvas.getContext("2d");
    const began = performance.now();
    const scale = width / (2 * radiusM);
    // Tiles fit together only if a degree is as wide for all of them, so its width changes in steps: at most 0.3 % off at 80° north.
    const row = Math.round(lat * 20) / 20;
    /** Pixels for a degree at that step, and the pixel in the upper left corner. */
    const measure = (row) => {
      const [kx, ky] = [111_320 * Math.cos((row * Math.PI) / 180) * scale, -110_540 * scale];
      return { kx, ky, left: Math.round(lon * kx - width / 2), top: Math.round(lat * ky - height / 2) };
    };
    const { kx, ky, left, top } = measure(row);
    const show = [];
    for (let j = Math.floor(top / TILE); j * TILE < top + height; j++) for (let i = Math.floor(left / TILE); i * TILE < left + width; i++) {
      const key = `${scale},${row},${i},${j}`;
      const [x, y] = [i * TILE, j * TILE];
      // Four pixels more all around: a line that runs just outside still shows its edge.
      const tile = tiles.get(key) ?? { x, y, box: { west: (x - 4) / kx, east: (x + TILE + 4) / kx, north: (y - 4) / ky, south: (y + TILE + 4) / ky }, cells: null, picture: null };
      // The last used stay the longest.
      tiles.delete(key);
      tiles.set(key, tile);
      tile.far = Math.hypot(x + TILE / 2 - left - width / 2, y + TILE / 2 - top - height / 2);
      show.push(tile);
    }
    let [slowest, painted, behind, at] = [0, 0, 0, performance.now()];
    for (const tile of show.sort((a, b) => a.far - b.far)) {
      const near = cells.filter((c) => meet(c, tile.box));
      if (tile.cells?.length === near.length && near.every((c, i) => c === tile.cells[i])) continue;
      // At least one in a call, and more only while there is room for one like the slowest: 4 ms in all.
      if (slowest && at - began + slowest > 4) { behind++; continue; }
      tile.picture ??= Object.assign(document.createElement("canvas"), { width: TILE, height: TILE });
      paintTile(tile.picture.getContext("2d"), tile, kx, ky, near);
      tile.cells = near;
      painted++;
      // Without a graphics card the browser paints only now, and the time is to count.
      ctx.drawImage(tile.picture, 0, 0);
      const done = performance.now();
      [slowest, at] = [Math.max(slowest, done - at, 0.1), done];
    }
    ctx.fillStyle = GROUND;
    ctx.fillRect(0, 0, width, height);
    // Over a step of latitude the tiles of the last one stay until all of the next are there.
    const was = behind && on.scale === scale && on.row !== row ? measure(on.row) : null;
    if (was) for (const [key, tile] of tiles) { if (tile.picture && key.startsWith(`${scale},${on.row},`)) ctx.drawImage(tile.picture, tile.x - was.left, tile.y - was.top); }
    else for (const tile of show) if (tile.picture) ctx.drawImage(tile.picture, tile.x - left, tile.y - top);
    if (!was) on = { row, scale };
    paintMarks(ctx, width, height, facing);
    for (const key of tiles.keys()) if (tiles.size > KEEP) tiles.delete(key); else break;
    return { painted, behind };
  };
}
