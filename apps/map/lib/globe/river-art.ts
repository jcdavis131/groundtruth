import type { TrafficWorld } from "./traffic";

/** Hudson surface in world metres. The wave field stays anchored during camera pans. */
export function drawRiver(
  ctx: CanvasRenderingContext2D, world: TrafficWorld, x: number, z: number, tick: number, radius: number,
): void {
  if (!(radius > 0) || !Number.isFinite(x + z + tick + radius)) return;
  const time = tick / 60, r = radius;
  ctx.save();
  const sea = ctx.createLinearGradient(x - r, z - r, x + r, z + r);
  sea.addColorStop(0, "#123e52");
  sea.addColorStop(0.32, "#146268");
  sea.addColorStop(0.56, "#10505e");
  sea.addColorStop(1, "#082e43");
  ctx.fillStyle = sea;
  ctx.fillRect(x - r, z - r, 2 * r, 2 * r);
  ctx.lineCap = "round";
  // Long current streaks and broken reflections. One stroke per light level.
  const size = 12 * Math.max(1, 2 ** Math.ceil(Math.log2(r / 152)));
  for (let layer = 0; layer < 3; layer++) {
    ctx.strokeStyle = ["#59ccbd19", "#a1e6df44", "#fff8d8ac"][layer];
    ctx.lineWidth = [0.38, 0.17, 0.24][layer];
    ctx.beginPath();
    for (let i = Math.floor((x - r) / size) - 1; i <= (x + r) / size + 1; i++) {
      for (let j = Math.floor((z - r) / size) - 1; j <= (z + r) / size + 1; j++) {
        const seed = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) >>> 0;
        const phase = seed % 997 + time * (1.1 + (seed % 13) / 23);
        const u = (i + (seed & 255) / 256) * size + 0.35 * Math.sin(phase);
        const v = (j + ((seed >>> 9) & 255) / 256) * size + 0.5 * Math.cos(phase);
        if (layer === 0) {
          ctx.moveTo(u - 2, v + 5);
          ctx.quadraticCurveTo(u + Math.sin(phase), v, u + 2, v - 5);
        } else {
          const wave = Math.sin(phase + u * 0.04) + Math.cos(0.085 * u + 0.034 * v + time * 0.38);
          if (layer === 2 && wave < 1.25) continue;
          const w = layer === 1 ? 1.3 + 0.46 * wave : 1.8 * (wave - 1.25);
          ctx.moveTo(u - w, v - w * 0.32);
          ctx.lineTo(u + w, v + w * 0.32);
        }
      }
    }
    ctx.stroke();
  }
  // Paired port and starboard floats along the channel edges.
  for (let i = 1; i < world.channel.length; i++) {
    const a = world.channel[i - 1], b = world.channel[i];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len;
    for (let d = 35; d < len; d += 76) for (const side of [-1, 1]) {
      const u = a.x + dx * d - dz * side * 55, v = a.z + dz * d + dx * side * 55;
      if (Math.abs(u - x) > r + 4 || Math.abs(v - z) > r + 4) continue;
      const bob = Math.sin(time * 2.4 + d);
      ctx.strokeStyle = "#c2ffef65"; ctx.lineWidth = 0.14;
      ctx.beginPath(); ctx.ellipse(u, v, 2 + bob * 0.4, 1.35, 0.32, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = side < 0 ? "#55eab2" : "#ff725a";
      ctx.strokeStyle = "#092733"; ctx.lineWidth = 0.28;
      ctx.beginPath(); ctx.arc(u, v + bob * 0.13, 0.86, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#fff5d4"; ctx.fillRect(u - 0.39, v - 0.51 + bob * 0.13, 0.58, 0.4);
    }
  }
  ctx.restore();
}
