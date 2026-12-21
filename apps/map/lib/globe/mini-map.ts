import type { Fleet } from "./pilots";
import { CHANNEL_HALF_WIDTH, type TrafficWorld, type WallSegment } from "./traffic";

type Point = { x: number; z: number };
const span = 300; // 300 m square, north up. Local x is east and z is south.
const margin = 64;
const cache = new WeakMap<TrafficWorld, Point & { streets: Path2D; walls: Path2D }>();

// Rebuild only when the camera leaves the padded window (or switches districts).
function district(world: TrafficWorld, x: number, z: number) {
  const prior = cache.get(world);
  if (prior && Math.abs(x - prior.x) < margin && Math.abs(z - prior.z) < margin) return prior;
  const radius = span / 2 + margin + 6;
  const streets = new Path2D(), walls = new Path2D();
  const nodes = world.graph.nodes;
  for (const a of nodes) {
    for (const edge of a.edges) {
      const b = nodes[edge.to];
      if (Math.min(a.x, b.x) > x + radius || Math.max(a.x, b.x) < x - radius ||
          Math.min(a.z, b.z) > z + radius || Math.max(a.z, b.z) < z - radius) continue;
      streets.moveTo(a.x, a.z);
      streets.lineTo(b.x, b.z);
    }
  }
  const { cell, cells } = world.walls;
  const seen = new Set<WallSegment>();
  for (let i = Math.floor((x - radius) / cell); i <= Math.floor((x + radius) / cell); i++) {
    for (let j = Math.floor((z - radius) / cell); j <= Math.floor((z + radius) / cell); j++) {
      const segments = cells.get(`${i},${j}`);
      if (!segments) continue;
      for (const s of segments) {
        if (seen.has(s)) continue;
        seen.add(s);
        walls.moveTo(s.ax, s.az);
        walls.lineTo(s.bx, s.bz);
      }
    }
  }
  const tile = { x, z, streets, walls };
  cache.set(world, tile);
  return tile;
}

export function drawMiniMap(
  canvas: HTMLCanvasElement | null, world: TrafficWorld | null,
  fleet: Fleet, trail: readonly Point[],
): void {
  const ctx = canvas?.getContext("2d");
  const focus = fleet.vehicles[fleet.spectate];
  if (!canvas || !ctx || !focus) return;
  const { x, z, heading } = focus.state;
  if (!Number.isFinite(x + z + heading)) return;
  ctx.save();
  ctx.setTransform(canvas.width / span, 0, 0, canvas.height / span, 0, 0);
  ctx.fillStyle = "#10202b";
  ctx.fillRect(0, 0, span, span);
  ctx.save();
  ctx.translate(span / 2 - x, span / 2 - z);
  ctx.lineJoin = ctx.lineCap = "round";

  // Keep a distance reference in free mode and beyond the mapped streets.
  ctx.beginPath();
  for (let i = -3; i <= 3; i++) {
    const gx = (Math.round(x / 50) + i) * 50, gz = (Math.round(z / 50) + i) * 50;
    ctx.moveTo(gx, z - 150); ctx.lineTo(gx, z + 150);
    ctx.moveTo(x - 150, gz); ctx.lineTo(x + 150, gz);
  }
  ctx.strokeStyle = "#223641"; ctx.lineWidth = 1.5; ctx.stroke();
  if (world) {
    const { streets, walls } = district(world, x, z);
    ctx.beginPath();
    for (const p of world.channel) ctx.lineTo(p.x, p.z);
    ctx.strokeStyle = "#48afcc"; ctx.lineWidth = 2 * CHANNEL_HALF_WIDTH + 4; ctx.stroke();
    ctx.strokeStyle = "#134663"; ctx.lineWidth = 2 * CHANNEL_HALF_WIDTH; ctx.stroke();
    ctx.strokeStyle = "#455665"; ctx.lineWidth = 2; ctx.stroke(walls);
    ctx.strokeStyle = "#90a6b3"; ctx.lineWidth = 7; ctx.stroke(streets);
  }

  ctx.beginPath();
  for (let i = Math.max(0, trail.length - 300); i < trail.length; i++) {
    const p = trail[i], last = trail[i - 1];
    // Never draw a cross-town connector after a handoff or teleport.
    if (!last || Math.hypot(p.x - last.x, p.z - last.z) > 30) ctx.moveTo(p.x, p.z);
    else ctx.lineTo(p.x, p.z);
  }
  ctx.strokeStyle = "#61ffcc"; ctx.lineWidth = 5; ctx.stroke();
  ctx.strokeStyle = "#08111c"; ctx.lineWidth = 3;
  for (const v of fleet.vehicles) {
    if (v === focus || Math.abs(v.state.x - x) > 158 || Math.abs(v.state.z - z) > 158) continue;
    ctx.beginPath();
    ctx.arc(v.state.x, v.state.z, v.id === fleet.controlled ? 10 : 8, 0, 2 * Math.PI);
    ctx.fillStyle = v.color; ctx.fill(); ctx.stroke();
  }
  ctx.translate(x, z); ctx.rotate(heading);
  ctx.beginPath();
  ctx.moveTo(0, -20); ctx.lineTo(14, 15); ctx.lineTo(0, 9); ctx.lineTo(-14, 15); ctx.closePath();
  ctx.lineWidth = 8; ctx.stroke();
  ctx.fillStyle = focus.color; ctx.fill();
  ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 3; ctx.stroke();
  ctx.restore();

  ctx.fillStyle = "#08151ff0";
  ctx.fillRect(12, 12, 36, 34); ctx.fillRect(12, 249, 84, 41);
  ctx.font = "bold 22px system-ui, sans-serif";
  ctx.textAlign = "center"; ctx.fillStyle = "#f5fbff";
  ctx.fillText("N", 30, 37);
  ctx.fillText("50 m", 54, 272);
  ctx.fillRect(29, 279, 50, 4);
  ctx.restore();
}
