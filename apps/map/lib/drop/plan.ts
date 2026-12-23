// The map in the city page, drawn from the very squares the city is built from, so the two cannot disagree.
// Metres on the grid, x east and y north; the picture has north up.

import type { Plan, PlanSquare, Point } from "./engine";

export interface MapView {
  /** The middle of the picture, metres. */
  x: number;
  y: number;
  /** CSS pixels a metre. */
  scale: number;
}

export interface Label {
  text: string;
  x: number;
  y: number;
  /** Radians, always readable from left to right. */
  turn: number;
}

export const MIN_SCALE = 0.08;
export const MAX_SCALE = 6;

export const toScreen = (v: MapView, w: number, h: number, [x, y]: Point): Point => [w / 2 + (x - v.x) * v.scale, h / 2 - (y - v.y) * v.scale];
export const toPlace = (v: MapView, w: number, h: number, sx: number, sy: number): Point => [v.x + (sx - w / 2) / v.scale, v.y - (sy - h / 2) / v.scale];

/** Closer or farther, with the place under (sx, sy) staying where it is. */
export function zoomed(v: MapView, w: number, h: number, factor: number, sx = w / 2, sy = h / 2): MapView {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
  const [x, y] = toPlace(v, w, h, sx, sy);
  return { scale, x: x - (sx - w / 2) / scale, y: y + (sy - h / 2) / scale };
}

/** One name a street, on its longest straight piece in the picture, none over another. */
export function labels(cells: PlanSquare[], v: MapView, w: number, h: number, measure: (s: string) => number): Label[] {
  const best = new Map<string, { len: number; a: Point; b: Point }>();
  for (const c of cells) {
    for (const s of c.streets) {
      if (!s.name || !s.cars) continue;
      for (let i = 1; i < s.line.length; i++) {
        const a = toScreen(v, w, h, s.line[i - 1]);
        const b = toScreen(v, w, h, s.line[i]);
        const mx = (a[0] + b[0]) / 2;
        const my = (a[1] + b[1]) / 2;
        if (mx < 0 || my < 0 || mx > w || my > h) continue;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len > (best.get(s.name)?.len ?? 0)) best.set(s.name, { len, a, b });
      }
    }
  }
  const out: Label[] = [];
  const taken: [number, number, number][] = [];
  for (const [text, { len, a, b }] of [...best].sort((p, q) => q[1].len - p[1].len || (p[0] < q[0] ? -1 : 1))) {
    const wide = measure(text);
    // A street is cut at every square, so its name may run past the piece it sits on.
    if (len < Math.min(24, wide * 0.4) || out.length >= 40) continue;
    const x = (a[0] + b[0]) / 2;
    const y = (a[1] + b[1]) / 2;
    const r = wide / 2 + 6;
    if (taken.some(([tx, ty, tr]) => Math.hypot(tx - x, ty - y) < (tr + r) * 0.72)) continue;
    taken.push([x, y, r]);
    let turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (turn > Math.PI / 2) turn -= Math.PI;
    if (turn <= -Math.PI / 2) turn += Math.PI;
    out.push({ text, x, y, turn });
  }
  return out;
}

export interface Ink {
  ground: string;
  building: string;
  street: string;
  path: string;
  water: string;
  park: string;
  text: string;
  halo: string;
  me: string;
  font: string;
}

const PATHS = /path|footway|steps|cycleway|pedestrian|track|bridleway/;

export function drawPlan(g: CanvasRenderingContext2D, plan: Plan, v: MapView, w: number, h: number, ink: Ink, places: { at: Point; name: string }[] = []): void {
  g.fillStyle = ink.ground;
  g.fillRect(0, 0, w, h);
  const [x0, y1] = toPlace(v, w, h, 0, 0);
  const [x1, y0] = toPlace(v, w, h, w, h);
  const cells = plan.cells.filter((c) => c.cx * 100 < x1 + 60 && c.cx * 100 + 100 > x0 - 60 && c.cy * 100 < y1 + 60 && c.cy * 100 + 100 > y0 - 60);
  const ring = (points: Point[]) => points.forEach((p, i) => { const [x, y] = toScreen(v, w, h, p); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
  const areas = (list: Point[][], colour: string) => {
    if (!list.length) return;
    g.beginPath();
    for (const r of list) { ring(r); g.closePath(); }
    g.fillStyle = colour;
    g.fill("evenodd");
  };
  for (const c of cells) for (const p of c.parks) areas([p], ink.park);
  for (const c of cells) for (const l of c.water) areas(l.rings, ink.water);
  g.lineCap = "round";
  g.lineJoin = "round";
  for (const walk of [true, false]) {
    for (const c of cells) {
      for (const s of c.streets) {
        const path = !s.cars || PATHS.test(s.cls);
        if (path !== walk || (walk && v.scale < 0.4) || s.line.length < 2) continue;
        g.beginPath();
        ring(s.line);
        g.strokeStyle = path ? ink.path : ink.street;
        g.lineWidth = Math.max(path ? 1 : 1.5, s.w * v.scale * (path ? 0.6 : 1));
        g.stroke();
      }
    }
  }
  // Every building once: it stands in each square it touches.
  if (v.scale >= 0.25) {
    const seen = new Set<string>();
    for (const c of cells) for (const b of c.buildings) if (!seen.has(b.id)) { seen.add(b.id); areas([b.ring], ink.building); }
  }
  const write = (text: string, x: number, y: number, turn = 0) => {
    g.save();
    g.translate(x, y);
    g.rotate(turn);
    g.lineWidth = 3;
    g.strokeStyle = ink.halo;
    g.strokeText(text, 0, 0);
    g.fillStyle = ink.text;
    g.fillText(text, 0, 0);
    g.restore();
  };
  g.font = `500 11px ${ink.font}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  if (v.scale >= 0.4) for (const l of labels(cells, v, w, h, (s) => g.measureText(s).width)) write(l.text, l.x, l.y, l.turn);
  for (const p of places) {
    const [x, y] = toScreen(v, w, h, p.at);
    g.beginPath();
    g.arc(x, y, 4, 0, 7);
    g.fillStyle = ink.me;
    g.fill();
    if (v.scale >= 1) write(p.name, x, y - 12);
  }
  const [mx, my] = toScreen(v, w, h, plan.at);
  g.save();
  g.translate(mx, my);
  g.rotate((plan.heading * Math.PI) / 180);
  g.beginPath();
  g.moveTo(0, -11); g.lineTo(7.5, 8); g.lineTo(0, 4); g.lineTo(-7.5, 8); g.closePath();
  g.fillStyle = ink.me;
  g.strokeStyle = ink.halo;
  g.lineWidth = 2;
  g.stroke();
  g.fill();
  g.restore();
}
