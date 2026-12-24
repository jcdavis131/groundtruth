// Mini-map (desktop): the mapped streets, buildings, water and green areas of the cells
// already loaded for the 3D view, north up, with the player at the centre. Nothing here
// is fetched for the map alone and nothing is invented: a place with no mapped streets
// shows an empty map with the player on it.

const text = new TextDecoder();
const ROAD_W = { motorway: 5, trunk: 4.5, primary: 4.5, secondary: 3.5, tertiary: 3, residential: 2.5, unclassified: 2.5, living_street: 2 };

/** Roads, buildings and areas from one cell reply (the same bytes the engine reads), or null. */
export function mapFeatures(bytes) {
  try {
    const parsed = JSON.parse(text.decode(bytes));
    const scene = parsed?.data ?? parsed;
    if (!scene || typeof scene !== "object") return null;
    const lines = (list) => (Array.isArray(list) ? list : [])
      .map((r) => ({ kind: r?.highway ?? r?.kind ?? "", pts: Array.isArray(r?.coordinates) ? r.coordinates : [] }))
      .filter((r) => r.pts.length > 1);
    const rings = (list) => (Array.isArray(list) ? list : [])
      .flatMap((b) => (Array.isArray(b?.rings) ? b.rings.map((pts) => ({ kind: b?.kind ?? "building", pts })) : []))
      .filter((r) => r.pts.length > 2);
    return { roads: lines(scene.roads), water: lines(scene.lines), areas: [...rings(scene.buildings), ...rings(scene.areas)] };
  } catch {
    return null;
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
  const near = (pts) => pts.some((p) => Math.abs(px(p) - width / 2) < width && Math.abs(py(p) - height / 2) < height);
  let drew = 0;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "rgba(22, 23, 25, 0.92)";
  ctx.fillRect(0, 0, width, height);

  const path = (pts, close) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(px(p), py(p)) : ctx.moveTo(px(p), py(p))));
    if (close) ctx.closePath();
  };
  for (const cell of cells) {
    for (const area of cell.areas) {
      if (!near(area.pts)) continue;
      path(area.pts, true);
      ctx.fillStyle = area.kind === "building" ? "rgba(185, 179, 164, 0.55)"
        : /water/.test(area.kind) ? "rgba(84, 130, 170, 0.8)" : "rgba(96, 140, 84, 0.55)";
      ctx.fill();
      drew++;
    }
    for (const line of cell.water) {
      if (!near(line.pts)) continue;
      path(line.pts, false);
      ctx.strokeStyle = "rgba(84, 130, 170, 0.9)";
      ctx.lineWidth = 3;
      ctx.stroke();
      drew++;
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const road of cell.roads) {
      if (!near(road.pts)) continue;
      path(road.pts, false);
      ctx.strokeStyle = "rgba(233, 228, 216, 0.85)";
      ctx.lineWidth = ROAD_W[road.kind] ?? 1.6;
      ctx.stroke();
      drew++;
    }
  }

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
