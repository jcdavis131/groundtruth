import type { Vehicle } from "./pilots";

// Local metre coordinates, bow toward -Y. Only fixed artwork paths enter this cache.
const shapes = new Map<string, Path2D>();
type Paint = string | CanvasGradient;

export function drawVehicle(
  ctx: CanvasRenderingContext2D, v: Vehicle, boat: boolean, focus: boolean, tick: number,
): void {
  const s = v.state, speed = Math.abs(s.speed), slip = s.travel - s.heading;
  const ink = "#0c1925", pearl = "#fffdf1", glass = "#163247", paint = v.color;
  const shape = (svg: string, fill: Paint, edge?: string, width = 0.085) => {
    let path = shapes.get(svg);
    if (!path) { path = new Path2D(svg); shapes.set(svg, path); }
    ctx.fillStyle = fill; ctx.fill(path);
    if (edge) { ctx.lineWidth = width; ctx.strokeStyle = edge; ctx.stroke(path); }
  };
  const box = (x: number, y: number, w: number, h: number, r: number, fill: Paint) => {
    ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fillStyle = fill; ctx.fill();
  };
  const shine = (half: number, colors: string[]) => {
    const g = ctx.createLinearGradient(-half, 0, half, 0);
    colors.forEach((c, i) => g.addColorStop(i / (colors.length - 1), c));
    return g;
  };
  const reflection = shine(1, ["#1a364b", "#507b90", "#25475b", "#132335"]);
  const sides = (draw: (side: number) => void) => {
    ctx.save(); draw(1); ctx.scale(-1, 1); draw(-1); ctx.restore();
  };
  ctx.save();
  ctx.lineJoin = ctx.lineCap = "round";
  if (boat) {
    // Two spreading ribbons and a moving train of foam follow the travel vector.
    if (speed > 0.2) {
      ctx.save();
      ctx.rotate(slip + (s.speed < 0 ? Math.PI : 0));
      ctx.globalAlpha *= Math.min(1, speed / 4);
      const extent = 4 + Math.min(speed, 10) * 1.8;
      const foam = ctx.createLinearGradient(0, 0, 0, extent);
      foam.addColorStop(0, "#ddffffaa"); foam.addColorStop(1, "#b7faff00");
      ctx.scale(1, extent / 14);
      sides(() => {
        shape("M1.2 -1 Q1.8 5 6.4 14 L4.7 14 Q1.3 5 1.2 -1Z", foam);
        for (let i = 0; i < 8; i++) {
          const d = (i + (tick % 32) / 32) / 8;
          box(0.2 + d * d * 3, 3.2 + 10 * d, 0.8 + d * 0.45, 0.22, 0.11, foam);
        }
      });
      ctx.restore();
    }
    const hull = "M0 -5.2 Q2.15 -3.45 1.55 3.75 Q1.45 4.8 1 4.85 H-1 Q-1.45 4.8 -1.55 3.75 Q-2.15 -3.45 0 -5.2Z";
    ctx.save(); ctx.translate(0.33, 0.43); shape(hull, "#031b3066"); ctx.restore();
    shape(hull, paint, focus ? pearl : ink, 0.14);
    ctx.save(); ctx.scale(0.86, 0.91);
    shape(hull, shine(1.4, ["#e3f1ec", "#fffdf3", "#c5d7d4"]), ink);
    ctx.restore();
    box(-0.88, 0.35, 1.76, 3.32, 0.4, glass);
    box(-0.66, 0.65, 1.32, 2.7, 0.25, "#bf9465");
    if (v.name === "Skipper") {
      const swing = 0.07 * Math.sin(tick / 90);
      ctx.save(); ctx.translate(0, -0.88); ctx.rotate(-0.45 + swing);
      shape("M0 0 Q2 2.4 0 5 L-0.48 4.8 Q0.35 2.7 0 0Z", "#19364950");
      shape("M0 0 Q1.4 2.4 0 5 Q-1.45 3.25 0 0Z", pearl, glass);
      shape("M-.54 2.4 Q0 2.7 .69 2.4 L.64 3.1 Q0 3.4 -.53 3Z", paint);
      ctx.restore();
      shape("M0 -4.65 Q-1.32 -2.4 0 -.88 Q.66 -2.5 0 -4.65Z", pearl, glass);
      box(-0.22, -1.1, 0.44, 0.44, 0.22, ink);
    } else {
      shape("M-1.32 -1.8 L1.18 -3.1 L1.31 -2.57 L-1.4 -1.22Z", paint);
      box(-1.05, -1.38, 2.1, 3.65, 0.4, reflection);
      box(-0.88, -0.64, 1.76, 2.5, 0.28, pearl);
      box(-0.6, 0.05, 1.2, 1.2, 0.6, "#ff692d");
      box(-0.26, 0.39, 0.52, 0.52, 0.26, pearl);
      const flash = tick % 48 < 24;
      box(-0.85, -0.8, 0.85, 0.35, 0.08, flash ? "#ffc1c7" : "#da2a30");
      box(0, -0.8, 0.85, 0.35, 0.08, flash ? "#166bd7" : "#a9fbff");
      sides(() => box(0.13, 4.48, 0.66, 0.78, 0.16, ink));
    }
  } else {
    const chassis = "M-.75 -2.19 Q0 -2.42 .75 -2.19 Q1 -2.11 1 -1.58 L.97 .6 Q1.12 2.01 .84 2.19 Q0 2.4 -.84 2.19 Q-1.12 2.01 -.97 .6 L-1 -1.58 Q-1 -2.11 -.75 -2.19Z";
    const slide = Math.min(1, Math.abs(Math.sin(slip)) * speed * 0.38);
    sides((side) => {
      if (slide > 0.14) {
        ctx.save(); ctx.translate(0.88, 1.43); ctx.rotate(slip * side);
        const length = Math.min(7, speed * 0.3) * Math.sign(s.speed);
        const rubber = ctx.createLinearGradient(0, 0, 0, length);
        rubber.addColorStop(0, "#12151ccc"); rubber.addColorStop(1, "#12151c00");
        ctx.globalAlpha *= slide; box(-0.13, 0, 0.26, length, 0.08, rubber); ctx.restore();
      }
    });
    ctx.save(); ctx.translate(0.18, 0.25); ctx.scale(1.09, 1.04);
    shape(chassis, "#020a1580"); ctx.restore();
    sides((side) => {
      box(0.8, 1.04, 0.29, 0.81, 0.11, ink);
      ctx.save(); ctx.translate(0.94, -1.41);
      // Counter the mirrored coordinate frame so both front wheels turn together.
      ctx.rotate(side * s.steer * 0.47);
      box(-0.16, -0.42, 0.32, 0.84, 0.09, ink); ctx.restore();
    });
    shape(chassis, paint, focus ? pearl : ink, focus ? 0.095 : 0.075);
    shape(chassis, shine(1, ["#0d152f50", "#ffffff46", "#ffffff0a", "#23324918", "#10192977"]));
    shape("M-.78 -1.02 Q0 -1.24 .78 -1.02 L.84 1.29 L.62 1.72 Q0 1.85 -.62 1.72 L-.84 1.29Z", reflection, ink);
    shape("M-.74 -1 L.19 -1.11 L-.52 -.42 L-.69 -.42Z", "#c7efff5c");
    shape("M-.62 -.4 Q0 -.54 .62 -.4 L.64 .96 Q0 1.1 -.64 .96Z", paint, ink);
    box(-0.48, -0.22, 0.96, 0.9, 0.14, glass);
    box(-0.4, -0.15, 0.8, 0.09, 0.04, "#98bdc9");
    box(-0.39, -2.28, 0.78, 0.15, 0.06, ink);
    box(-0.77, 2.08, 1.54, 0.16, 0.05, ink);
    sides(() => {
      shape("M.46 -2.05 L.85 -1.98 L.9 -1.73 L.46 -1.87Z", "#fff7c5", pearl, 0.07);
      shape("M.72 -1.69 L.56 -1.21 L.49 -1.24Z", "#ffffff94");
      box(0.87, -0.72, 0.33, 0.18, 0.07, ink);
      box(0.37, 1.91, 0.53, 0.21, 0.06, "#ff2147");
      box(0.46, 1.95, 0.38, 0.07, 0.03, "#ffc09e");
    });
  }
  ctx.restore();
}
