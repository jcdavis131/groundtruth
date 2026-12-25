"use client";
// The canvas Santa flies on (./paint.ts draws it). It runs while the page is seen. Until the team's sheet
// is here, and for good when it does not come, the plain drawing (./Sleigh.tsx) flies in its place.

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { GIFTS, TEAM, WAVE } from "@/lib/santa/art";
import { cssPose, pose } from "@/lib/santa/fx";
import { ROOM, createPainter, type Feed, type Sheets } from "./paint";
import Sleigh from "./Sleigh";

const HIGH = TEAM.h / TEAM.w;

/**
 * The whole team can be tapped, Rudolph too, and the free corners round it still turn the globe. This is
 * the frame of the picture with its anchor on the place; it is moved, tilted and turned together with what is drawn.
 */
const TAP: CSSProperties = {
  width: "var(--santa)",
  height: `calc(var(--santa) * ${HIGH.toFixed(4)})`,
  left: `calc(var(--santa) * ${(-TEAM.anchor[0] / TEAM.w).toFixed(4)})`,
  top: `calc(var(--santa) * ${(-TEAM.anchor[1] / TEAM.w).toFixed(4)})`,
  transformOrigin: `${((100 * TEAM.anchor[0]) / TEAM.w).toFixed(2)}% ${((100 * TEAM.anchor[1]) / TEAM.h).toFixed(2)}%`,
  clipPath: "polygon(0 0, 12% 0, 52% 16%, 68% 8%, 100% 12%, 100% 100%, 72% 100%, 44% 62%, 0 38%)",
};

export default function SantaCanvas({ feed, west, onTap }: { feed: RefObject<Feed>; west: boolean; onTap: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const tap = useRef<HTMLButtonElement>(null);
  const [ready, setReady] = useState(false);

  // The plain drawing does not tilt.
  useEffect(() => {
    if (!ready && tap.current) tap.current.style.transform = cssPose(pose(west ? 1 : -1, 0, 0.13, { a: 1, b: 0, c: 0, d: 1, lift: 0 }), HIGH);
  }, [ready, west]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const stop = new AbortController();
    const { signal } = stop;
    const load = async (src: string) => {
      const answer = await fetch(src, { signal });
      if (!answer.ok) throw new Error(`${src}: ${answer.status}`);
      // A bitmap is unpacked off the page's own thread and stays unpacked.
      const sheet = await createImageBitmap(await answer.blob());
      if (signal.aborted) sheet.close();
      else signal.addEventListener("abort", () => sheet.close());
      return sheet;
    };
    const fly = async () => {
      const sheets: Sheets = { team: await load(TEAM.src), wave: null, gifts: null };
      if (signal.aborted) return;
      // He flies as soon as the team is here; the arm and the presents join him when they come.
      void load(WAVE.src).then((sheet) => { sheets.wave = sheet; }).catch(() => {});
      void load(GIFTS.src).then((sheet) => { sheets.gifts = sheet; }).catch(() => {});
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
      let paint = createPainter(canvas, sheets, feed.current, motion.matches);
      const show = (dt: number) => {
        const stance = paint(dt);
        if (tap.current) tap.current.style.transform = cssPose(stance, HIGH);
      };
      let frame = 0;
      let last = 0;
      let sized = false;
      const tick = (now: number) => {
        frame = requestAnimationFrame(tick);
        // A still picture only has to follow him now and then.
        if (motion.matches && last && now - last < 400) return;
        show(last ? (now - last) / 1000 : 0);
        last = now;
      };
      const run = () => {
        if (signal.aborted || !sized) return;
        cancelAnimationFrame(frame);
        last = 0;
        if (!document.hidden) frame = requestAnimationFrame(tick);
      };
      const size = new ResizeObserver(() => {
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(canvas.clientWidth * ratio);
        canvas.height = Math.round(canvas.clientHeight * ratio);
        show(0);
        setReady(true);
        // The loop starts with the first size: a frame before it would draw his first stars in the wrong place.
        if (sized) return;
        sized = true;
        run();
      });
      size.observe(canvas);
      document.addEventListener("visibilitychange", run, { signal });
      motion.addEventListener("change", () => { paint = createPainter(canvas, sheets, feed.current, motion.matches); }, { signal });
      signal.addEventListener("abort", () => { size.disconnect(); cancelAnimationFrame(frame); });
    };
    fly().catch(() => { /* the plain drawing goes on flying */ });
    return () => stop.abort();
  }, [feed]);

  return (
    <>
      <canvas
        ref={ref}
        role="img"
        aria-label="Santa in his sleigh with his reindeer"
        className="absolute max-w-none"
        style={{
          width: `calc(var(--santa) * ${ROOM.w})`,
          height: `calc(var(--santa) * ${ROOM.h * HIGH})`,
          left: `calc(var(--santa) * ${-ROOM.w / 2})`,
          top: `calc(var(--santa) * ${-ROOM.foot * HIGH})`,
        }}
      />
      {!ready && (
        <span aria-hidden>
          <Sleigh
            className={`absolute drop-shadow-[0_0_10px_rgba(255,220,140,.7)] ${west ? "" : "-scale-x-100"}`}
            style={{ width: "calc(var(--santa) * .6)", left: "calc(var(--santa) * -.3)", bottom: "calc(var(--santa) * .06)" }}
          />
        </span>
      )}
      <button
        ref={tap}
        type="button"
        aria-label="Say hello to Santa"
        onClick={onTap}
        className="pointer-events-auto absolute cursor-pointer outline-none focus-visible:bg-white/25"
        style={TAP}
      />
    </>
  );
}
