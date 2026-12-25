// Draws Santa's team on a canvas: a dark halo, star dust, the clay team (public/santa-team, described by
// lib/santa/art.ts), Rudolph's nose, the lantern and the presents. The clay moves in twelve poses a second,
// as in stop motion; its flight is smooth. The point (0, 0) is the place on the globe;
// he flies a little above it. One call a frame; nothing is allocated while it runs.

import { GIFTS, TEAM, WAVE, type Sheet } from "@/lib/santa/art";
import { Pool, createGallop, createTurn, giftAt, pose, seeded, spring, type Falling, type Pose } from "@/lib/santa/fx";

/** The tracker writes this on every frame of the globe; the painter only reads it. */
export interface Feed {
  /** The side of the screen he flies to. */
  west: boolean;
  /** How far his nose is up along his way, in radians. */
  pitch: number;
  mode: "fly" | "stop" | "rest";
  /** False while he is behind the Earth. */
  shown: boolean;
  /** Counts the taps on him. */
  taps: number;
}

/** The arm and the presents may come after the team. */
export interface Sheets { team: CanvasImageSource; wave: CanvasImageSource | null; gifts: CanvasImageSource | null }

/** The canvas is this many times as wide and high as the team, so that dust and glow end inside it. */
export const ROOM = { w: 2, h: 1.95, /** Where the place is, from the top. */ foot: 1.5 } as const;

const SPARK = { gold: 0, white: 1, star: 2, mist: 3 } as const;
const BLINK = [6, 7.3, 5.1, 1.2];
const DUST = 170;
const BAG = 14;
/** A present's fall in seconds. */
const FALL = 1.7;
/** Between the resting and the waving arm, in seconds. */
const FADE = 0.14;

export function createPainter(canvas: HTMLCanvasElement, sheets: Sheets, feed: Feed, still = false, seed = 1224) {
  const ctx = canvas.getContext("2d")!;
  const random = seeded(seed);
  const between = (a: number, b: number) => a + (b - a) * random();

  const figure = sheet(TEAM.w, TEAM.h);
  const halo = glow(128, [[0, "rgba(3,9,28,.78)"], [0.45, "rgba(5,14,40,.5)"], [1, "rgba(6,18,52,0)"]]);
  const ruby = glow(64, [[0, "rgba(255,190,170,1)"], [0.14, "rgba(255,70,48,.95)"], [0.4, "rgba(255,30,20,.35)"], [1, "rgba(255,0,0,0)"]]);
  const amber = glow(96, [[0, "rgba(255,220,140,.95)"], [0.16, "rgba(255,176,76,.5)"], [0.5, "rgba(255,140,40,.14)"], [1, "rgba(255,120,20,0)"]]);
  const sparks = [
    glow(32, [[0, "rgba(255,246,214,1)"], [0.22, "rgba(255,206,104,.9)"], [1, "rgba(255,160,40,0)"]]),
    glow(32, [[0, "rgba(255,255,255,1)"], [0.2, "rgba(214,232,255,.85)"], [1, "rgba(150,190,255,0)"]]),
    star(48),
    glow(48, [[0, "rgba(255,214,140,.5)"], [1, "rgba(255,180,80,0)"]]),
  ];

  const turn = createTurn(feed.west);
  const gallop = createGallop(TEAM.frames, TEAM.fps);
  const pool = new Pool(DUST);
  const bag = Array.from({ length: BAG }, () => ({ t: -1, x: 0, y: 0, to: 0, kind: 0, spin: 1, from: 0 }));
  const falling: Falling = { x: 0, y: 0, scale: 0, alpha: 0 };
  const lift = { x: 0.13, v: 0 };
  const pitch = { x: 0, v: 0 };
  const stance = pose(feed.west ? 1 : -1, 0, lift.x, { a: 1, b: 0, c: 0, d: 1, lift: 0 });
  let time = 0;
  let mode: Feed["mode"] | null = null;
  let taps = feed.taps;
  let waveLeft = 0;
  let waving = 0;
  let nextWave = 2.5;
  let nextGift = 0;
  let owed = 0;
  let first = true;
  let drawn = -1;
  let drawnWave = -1;

  function give(x: number, y: number) {
    if (!sheets.gifts) return;
    for (const g of bag) {
      if (g.t >= 0) continue;
      g.t = 0;
      g.x = x;
      g.y = y;
      g.to = between(-0.035, 0.035);
      g.kind = Math.floor(random() * GIFTS.kinds);
      g.spin = between(9, 15);
      g.from = random() * GIFTS.cols;
      return;
    }
  }

  function burst(x: number, y: number, n: number, speed: number, w: number) {
    for (let i = 0; i < n; i++) {
      const a = random() * 2 * Math.PI;
      const v = speed * between(0.35, 1) * w;
      pool.add(x, y, Math.cos(a) * v, Math.sin(a) * v * 0.8, between(0.5, 1.1), between(0.018, 0.05) * w, i % 3 === 0 ? SPARK.star : i % 3 === 1 ? SPARK.gold : SPARK.white, random() * 6);
    }
  }

  /** The gallop frame, with the waving arm blended in, on its own canvas. */
  function compose(frame: number) {
    if (frame === drawn && waving === drawnWave) return;
    drawn = frame;
    drawnWave = waving;
    const f = figure.ctx;
    f.globalAlpha = 1;
    f.globalCompositeOperation = "copy";
    f.drawImage(sheets.team, col(TEAM, frame), row(TEAM, frame), TEAM.w, TEAM.h, 0, 0, TEAM.w, TEAM.h);
    f.globalCompositeOperation = "source-over";
    if (waving <= 0 || !sheets.wave) return;
    f.clearRect(WAVE.x, WAVE.y, WAVE.w, WAVE.h);
    if (waving < 1) {
      f.globalCompositeOperation = "lighter";
      f.globalAlpha = 1 - waving;
      f.drawImage(sheets.team, col(TEAM, frame) + WAVE.x, row(TEAM, frame) + WAVE.y, WAVE.w, WAVE.h, WAVE.x, WAVE.y, WAVE.w, WAVE.h);
    }
    f.globalAlpha = waving;
    const k = frame % WAVE.frames;
    f.drawImage(sheets.wave, col(WAVE, k), row(WAVE, k), WAVE.w, WAVE.h, WAVE.x, WAVE.y, WAVE.w, WAVE.h);
  }

  /** Draw the next frame, `dt` seconds after the last, and tell how he stands in it. */
  return function paint(dt: number): Pose {
    const w = canvas.width / ROOM.w;
    const k = w / TEAM.w;
    const cx = canvas.width / 2;
    const cy = ROOM.foot * TEAM.h * k;
    dt = Math.min(dt, 0.1);
    time += dt;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!feed.shown || w === 0) return stance;

    // What he is doing now.
    const flying = feed.mode === "fly";
    const nose = flying ? feed.pitch : 0;
    if (feed.mode !== mode) {
      if (mode === "stop" && flying) { pitch.v += 0.45; lift.v += 0.12; }
      if (mode === "fly" && !flying) pitch.v += 0.3;
      if (feed.mode === "stop") { waveLeft = 3.2; nextGift = mode === null ? 0.8 : 1.1; }
      mode = feed.mode;
    }
    const side = turn.step(feed.west, still ? 1 : dt);
    const swing = still ? 0 : 1;
    spring(lift, (flying ? 0.17 : 0.1) + swing * (flying ? 0.011 : 0.007) * (Math.sin(time * 2.1) + 0.5 * Math.sin(time * 3.3 + 1)), dt, 0.55, 0.62);
    spring(pitch, nose + swing * (flying ? 0.026 : 0.012) * Math.sin(time * 1.7 + 0.6), dt, 0.6, 0.5);
    if (still) { lift.x = flying ? 0.17 : 0.1; pitch.x = nose; }
    const frame = still ? 0 : gallop.step(flying ? 1 : 0.75, dt);

    if (!still) {
      nextWave -= dt;
      if (nextWave <= 0) { waveLeft = Math.max(waveLeft, 2.4); nextWave = between(9, 16); }
      if (feed.taps !== taps) { waveLeft = 3; nextWave = between(9, 16); }
      waveLeft -= dt;
      waving = Math.min(1, Math.max(0, waving + (waveLeft > 0 && sheets.wave ? dt : -dt) / FADE));
    }

    // From the art to the canvas: about the anchor, nose up, then turned.
    const { a, b, c, d } = pose(side, pitch.x, lift.x, stance);
    const high = cy - lift.x * w;
    const px = (x: number, y: number) => cx + (a * (x - TEAM.anchor[0]) + c * (y - TEAM.anchor[1])) * k;
    const py = (x: number, y: number) => high + (b * (x - TEAM.anchor[0]) + d * (y - TEAM.anchor[1])) * k;

    // The halo takes the city lights back a little behind him.
    ctx.drawImage(halo, px(TEAM.w * 0.47, TEAM.h * 0.5) - 0.66 * w, py(TEAM.w * 0.47, TEAM.h * 0.5) - 0.4 * w, 1.32 * w, 0.8 * w);

    if (!still) {
      const tx = px(TEAM.trail[0], TEAM.trail[1]);
      const ty = py(TEAM.trail[0], TEAM.trail[1]);
      const bx = px(TEAM.anchor[0] + TEAM.w * 0.05, TEAM.anchor[1] - TEAM.h * 0.3);
      const by = py(TEAM.anchor[0] + TEAM.w * 0.05, TEAM.anchor[1] - TEAM.h * 0.3);
      if (first) burst(bx, by, 40, 0.8, w); // out of the plain drawing he comes in a shower of stars
      first = false;
      if (feed.taps !== taps) {
        taps = feed.taps;
        burst(bx, by, 26, 0.5, w);
        give(bx, by);
        give(bx + 0.03 * w, by);
      }
      // Dust: soft mist that makes the streak, and sparks in it.
      owed += dt * (flying ? 82 : 11);
      while (owed >= 1) {
        owed--;
        const r = random();
        const kind = r < 0.3 ? SPARK.mist : r < 0.68 ? SPARK.gold : r < 0.88 ? SPARK.white : SPARK.star;
        const v = (flying ? between(0.3, 0.62) : between(0.02, 0.1)) * w * side;
        pool.add(
          tx + between(-0.05, 0.02) * w * side, ty + between(-0.022, 0.016) * w, v, (between(-0.03, 0.05) + pitch.x * 0.35) * w,
          kind === SPARK.mist ? between(0.6, 1) : between(0.8, 1.7),
          (kind === SPARK.mist ? between(0.06, 0.11) : kind === SPARK.star ? between(0.025, 0.055) : between(0.011, 0.028)) * w, kind, random() * 6,
        );
      }
      pool.step(dt, 0.045 * w, 0.75);
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < pool.n; i++) {
        const light = pool.fade(i);
        if (light === 0) continue;
        const kind = pool.kind[i];
        const s = pool.size[i];
        ctx.globalAlpha = light * (0.62 + 0.38 * Math.sin(time * BLINK[kind] * 2 + pool.seed[i]));
        ctx.drawImage(sparks[kind], pool.x[i] - s / 2, pool.y[i] - s / 2, s, s);
      }
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;

      if (feed.mode === "stop") {
        nextGift -= dt;
        if (nextGift <= 0) { give(bx, by); nextGift = between(0.7, 1.6); }
      }
    }

    compose(frame);
    ctx.setTransform(a, b, c, d, cx, high);
    ctx.drawImage(figure.canvas, -TEAM.anchor[0] * k, -TEAM.anchor[1] * k, TEAM.w * k, TEAM.h * k);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    const [nx, ny] = TEAM.noses[frame % TEAM.noses.length];
    const r = 0.1 * w * (still ? 1 : 0.86 + 0.14 * Math.sin(time * 4.2));
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = still ? 0.8 : 0.72 + 0.2 * Math.sin(time * 4.2);
    ctx.drawImage(ruby, px(nx, ny) - r / 2, py(nx, ny) - r / 2, r, r);
    // The near lantern: a small warm light that is never quite still.
    const [lx, ly] = TEAM.lamps[frame % TEAM.lamps.length];
    const l = 0.2 * w;
    ctx.globalAlpha = still ? 0.6 : 0.58 + 0.07 * Math.sin(time * 5.3) + 0.05 * Math.sin(time * 8.9 + 1);
    ctx.drawImage(amber, px(lx, ly) - l / 2, py(lx, ly) - l / 2, l, l);
    ctx.globalCompositeOperation = "source-over";

    // Presents in front of him, on their way down to the place.
    if (!still && sheets.gifts) for (const g of bag) {
      if (g.t < 0) continue;
      g.t += dt / FALL;
      if (g.t >= 1) {
        g.t = -1;
        burst(cx + g.to * w, cy, 8, 0.16, w);
        continue;
      }
      giftAt(g.t, g.x, g.y, cx + g.to * w, cy, falling);
      const size = 0.105 * w * falling.scale;
      const turned = Math.floor(g.from + time * g.spin) % GIFTS.cols;
      ctx.globalAlpha = falling.alpha;
      ctx.drawImage(sheets.gifts, turned * GIFTS.w, g.kind * GIFTS.h, GIFTS.w, GIFTS.h, falling.x - size / 2, falling.y - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
    return stance;
  };
}

const col = (s: Sheet, frame: number) => (frame % s.cols) * s.w;
const row = (s: Sheet, frame: number) => Math.floor(frame / s.cols) * s.h;

function sheet(w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext("2d")! };
}

function glow(size: number, stops: ReadonlyArray<readonly [number, string]>) {
  const { canvas, ctx } = sheet(size, size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, color] of stops) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

/** A four-pointed star with a soft heart. */
function star(size: number) {
  const { canvas, ctx } = sheet(size, size);
  const c = size / 2;
  ctx.drawImage(glow(size, [[0, "rgba(255,244,200,.9)"], [0.3, "rgba(255,214,120,.28)"], [1, "rgba(255,190,80,0)"]]), 0, 0);
  ctx.fillStyle = "#fffdf2";
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 ? c * 0.1 : c * 0.94;
    const a = (i * Math.PI) / 4;
    ctx.lineTo(c + r * Math.sin(a), c - r * Math.cos(a));
  }
  ctx.fill();
  return canvas;
}
