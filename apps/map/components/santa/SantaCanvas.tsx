"use client";
// The canvas Santa flies on (./paint.ts draws it). It runs while the page is seen. Until the team's sheet
// is here, and for good when it does not come, the plain drawing (./Sleigh.tsx) flies in its place.

import { useEffect, useRef, useState, type RefObject } from "react";
import { GIFTS, TEAM, WAVE } from "@/lib/santa/art";
import { ROOM, createPainter, type Feed, type Sheets } from "./paint";
import Sleigh from "./Sleigh";

export default function SantaCanvas({ feed, west }: { feed: RefObject<Feed>; west: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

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
      let frame = 0;
      let last = 0;
      const tick = (now: number) => {
        frame = requestAnimationFrame(tick);
        // A still picture only has to follow him now and then.
        if (motion.matches && last && now - last < 400) return;
        paint(last ? (now - last) / 1000 : 0);
        last = now;
      };
      const run = () => {
        if (signal.aborted) return;
        cancelAnimationFrame(frame);
        last = 0;
        if (!document.hidden) frame = requestAnimationFrame(tick);
      };
      const size = new ResizeObserver(() => {
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(canvas.clientWidth * ratio);
        canvas.height = Math.round(canvas.clientHeight * ratio);
        paint(0);
        setReady(true);
      });
      size.observe(canvas);
      document.addEventListener("visibilitychange", run, { signal });
      motion.addEventListener("change", () => { paint = createPainter(canvas, sheets, feed.current, motion.matches); }, { signal });
      signal.addEventListener("abort", () => { size.disconnect(); cancelAnimationFrame(frame); });
      run();
    };
    fly().catch(() => { /* the plain drawing goes on flying */ });
    return () => stop.abort();
  }, [feed]);

  const high = TEAM.h / TEAM.w;
  return (
    <>
      <canvas
        ref={ref}
        role="img"
        aria-label="Santa in his sleigh with his reindeer"
        className="absolute max-w-none"
        style={{
          width: `calc(var(--santa) * ${ROOM.w})`,
          height: `calc(var(--santa) * ${ROOM.h * high})`,
          left: `calc(var(--santa) * ${-ROOM.w / 2})`,
          top: `calc(var(--santa) * ${-ROOM.foot * high})`,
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
    </>
  );
}
