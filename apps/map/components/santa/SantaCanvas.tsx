"use client";
// The canvas Santa flies on (./paint.ts draws it). It loads the rendered sheets, runs while the page is
// seen, and gives way to the plain drawing (./Sleigh.tsx) when a sheet does not come.

import { useEffect, useRef, useState, type RefObject } from "react";
import { GIFTS, TEAM, WAVE } from "@/lib/santa/art";
import { ROOM, createPainter, type Feed } from "./paint";
import Sleigh from "./Sleigh";

const load = async (src: string) => {
  const image = new Image();
  image.src = src;
  await image.decode();
  // A bitmap stays unpacked; the browser may drop an image's pixels and unpack them again in mid-flight.
  return createImageBitmap(image);
};

export default function SantaCanvas({ feed, west }: { feed: RefObject<Feed>; west: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [plain, setPlain] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let gone = false;
    let frame = 0;
    let end = () => {};
    void Promise.all([load(TEAM.src), load(WAVE.src), load(GIFTS.src)]).then(([team, wave, gifts]) => {
      const free = () => { for (const sheet of [team, wave, gifts]) sheet.close(); };
      if (gone) return free();
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
      let paint = createPainter(canvas, { team, wave, gifts }, feed.current, motion.matches);
      let last = 0;
      const tick = (now: number) => {
        frame = requestAnimationFrame(tick);
        // A still picture only has to follow him now and then.
        if (motion.matches && last && now - last < 400) return;
        paint(last ? (now - last) / 1000 : 0);
        last = now;
      };
      const run = () => {
        cancelAnimationFrame(frame);
        last = 0;
        if (!document.hidden) frame = requestAnimationFrame(tick);
      };
      const calm = () => { paint = createPainter(canvas, { team, wave, gifts }, feed.current, motion.matches); };
      const size = new ResizeObserver(() => {
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(canvas.clientWidth * ratio);
        canvas.height = Math.round(canvas.clientHeight * ratio);
        last = 0;
      });
      size.observe(canvas);
      document.addEventListener("visibilitychange", run);
      motion.addEventListener("change", calm);
      run();
      end = () => {
        size.disconnect();
        document.removeEventListener("visibilitychange", run);
        motion.removeEventListener("change", calm);
        free();
      };
    }).catch(() => { if (!gone) setPlain(true); });
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      end();
    };
  }, [feed]);

  if (plain) {
    return (
      <Sleigh
        className={`absolute drop-shadow-[0_0_10px_rgba(255,220,140,.7)] ${west ? "" : "-scale-x-100"}`}
        style={{ width: "calc(var(--santa) * .6)", left: "calc(var(--santa) * -.3)", bottom: "calc(var(--santa) * .06)" }}
      />
    );
  }
  const high = TEAM.h / TEAM.w;
  return (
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
  );
}
