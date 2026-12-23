"use client";
// Names on the real places near the player. They follow the picture frame by frame, without React in between.

import { useEffect, useRef } from "react";
import type { Game } from "@/lib/drop/engine";
import type { NearNote } from "@/lib/drop/notes";
import { useDropUi } from "@/lib/drop/store";
import { metres } from "@/lib/drop/words";
import { FOCUS } from "./bits";

const MOST = 5;
const WITHIN_M = 220;

export default function NoteTags({ game, notes }: { game: Game | null; notes: NearNote[] }) {
  const box = useRef<HTMLDivElement>(null);
  const hidden = useDropUi((s) => s.panel === "map" || s.paused);
  const shown = notes.filter((n) => n.d <= WITHIN_M).slice(0, MOST);
  const key = shown.map((n) => `${n.lat},${n.lon}`).join(" ");
  useEffect(() => {
    if (!game || !key || hidden) return;
    const spots = key.split(" ").map((s) => s.split(",").map(Number));
    let raf = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      const tags = box.current?.children;
      if (!tags) return;
      const placed: [number, number][] = [];
      spots.forEach(([lat, lon], i) => {
        const tag = tags[i] as HTMLElement | undefined;
        if (!tag) return;
        const p = game.project(lat, lon, 9);
        const w = window.innerWidth;
        const seen = p && p.d > 6 && p.x > 60 && p.x < w - 60 && p.y > 70 && p.y < window.innerHeight - 130 && !placed.some(([x, y]) => Math.abs(x - p.x) < 190 && Math.abs(y - p.y) < 40);
        tag.style.visibility = seen ? "visible" : "hidden";
        if (!seen) return;
        placed.push([p.x, p.y]);
        tag.style.transform = `translate(-50%, -100%) translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
      });
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [game, key, hidden]);
  if (hidden) return null;
  return (
    <div ref={box} className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {shown.map((n) => (
        <button
          key={n.url}
          type="button"
          tabIndex={-1}
          onClick={() => useDropUi.setState({ panel: "notes" })}
          style={{ visibility: "hidden" }}
          className={`hud-panel pointer-events-auto !absolute left-0 top-0 max-w-[180px] truncate px-2.5 py-1 text-[12px] font-medium ${FOCUS}`}
        >
          {n.title} <span className="font-normal text-muted-foreground">{metres(n.d)}</span>
        </button>
      ))}
    </div>
  );
}
