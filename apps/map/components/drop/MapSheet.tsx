"use client";
// The map in the city: the squares that are loaded, with real street names. A click goes there.

import { useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, Minus, Plus } from "lucide-react";
import type { Game, Point } from "@/lib/drop/engine";
import type { NearNote } from "@/lib/drop/notes";
import { drawPlan, toPlace, zoomed, type MapView } from "@/lib/drop/plan";
import { FOCUS, MAIN_BUTTON, Sheet } from "./bits";

const START_SCALE = 1.1;

export default function MapSheet({ game, notes, onClose }: { game: Game | null; notes: NearNote[]; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [scale, setScale] = useState(START_SCALE);
  // Null: the map stays with the player. A place: it was moved there by hand.
  const [middle, setMiddle] = useState<Point | null>(null);
  const [goal, setGoal] = useState<Point | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean; view: MapView } | null>(null);
  const ink = useInk();
  const latest = useRef({ scale, middle, goal, notes });
  useEffect(() => { latest.current = { scale, middle, goal, notes }; }, [scale, middle, goal, notes]);

  const view = (): MapView | null => {
    const at = game?.plan()?.at;
    const m = latest.current.middle ?? at;
    return m ? { x: m[0], y: m[1], scale: latest.current.scale } : null;
  };

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext("2d");
    if (!el || !g || !game) return;
    let timer: ReturnType<typeof setTimeout>;
    const draw = () => {
      const plan = game.plan();
      const { scale, middle, goal, notes } = latest.current;
      const w = el.clientWidth, h = el.clientHeight, r = Math.min(2, window.devicePixelRatio || 1);
      if (plan && w && h) {
        if (el.width !== Math.round(w * r) || el.height !== Math.round(h * r)) { el.width = Math.round(w * r); el.height = Math.round(h * r); }
        g.setTransform(r, 0, 0, r, 0, 0);
        const at = middle ?? plan.at;
        const places = notes.map((n) => ({ at: plan.xy(n.lat, n.lon), name: n.title }));
        drawPlan(g, plan, { x: at[0], y: at[1], scale }, w, h, ink, goal ? [...places, { at: goal, name: "Here" }] : places);
      }
      timer = setTimeout(draw, 120);
    };
    draw();
    return () => clearTimeout(timer);
  }, [game, ink]);

  // The wheel must not scroll the panel, and React listens passively.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const m = latest.current.middle ?? game?.plan()?.at;
      if (!m) return;
      const b = el.getBoundingClientRect();
      const z = zoomed({ x: m[0], y: m[1], scale: latest.current.scale }, el.clientWidth, el.clientHeight, Math.exp(-e.deltaY * 0.0015), e.clientX - b.left, e.clientY - b.top);
      setScale(z.scale);
      if (latest.current.middle) setMiddle([z.x, z.y]);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [game]);

  const by = (f: number) => setScale((s) => zoomed({ x: 0, y: 0, scale: s }, 1, 1, f).scale);
  const move = (dx: number, dy: number) => { const v = view(); if (v) setMiddle([v.x + dx / v.scale, v.y + dy / v.scale]); };
  const go = (p: Point | null) => { const v = view(); const to = p ?? (v && [v.x, v.y]); if (to) { onClose(); void game?.hop(to[0], to[1]); } };
  const round = `grid size-11 place-items-center rounded-md border border-border bg-background text-foreground hover:bg-accent ${FOCUS}`;
  return (
    <Sheet title="Map" onClose={onClose} wide>
      <div className="relative -m-4 h-[min(52dvh,480px)]">
        <canvas
          ref={canvas}
          data-first
          tabIndex={0}
          role="application"
          aria-label="Map of the streets around you. Arrow keys move it, plus and minus zoom, Enter goes to its middle."
          className="absolute inset-0 size-full cursor-crosshair touch-none outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onKeyDown={(e) => {
            const step: Record<string, [number, number]> = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
            if (step[e.key]) move(...step[e.key]);
            else if (e.key === "+" || e.key === "=") by(1.4);
            else if (e.key === "-") by(1 / 1.4);
            else if (e.key === "Enter") go(goal);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
          onPointerDown={(e) => { const v = view(); if (v) { drag.current = { x: e.clientX, y: e.clientY, moved: false, view: v }; e.currentTarget.setPointerCapture(e.pointerId); } }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const dx = e.clientX - d.x, dy = e.clientY - d.y;
            if (!d.moved && Math.hypot(dx, dy) < 6) return;
            d.moved = true;
            setMiddle([d.view.x - dx / d.view.scale, d.view.y + dy / d.view.scale]);
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!d || d.moved) return;
            const b = e.currentTarget.getBoundingClientRect();
            setGoal(toPlace(d.view, b.width, b.height, e.clientX - b.left, e.clientY - b.top));
          }}
          onPointerCancel={() => { drag.current = null; }}
        />
        <div className="absolute right-2 top-2 flex flex-col gap-1.5">
          <button type="button" aria-label="Closer" onClick={() => by(1.4)} className={round}><Plus className="size-4" aria-hidden="true" /></button>
          <button type="button" aria-label="Farther" onClick={() => by(1 / 1.4)} className={round}><Minus className="size-4" aria-hidden="true" /></button>
          {middle && <button type="button" aria-label="Back to me" onClick={() => setMiddle(null)} className={round}><Crosshair className="size-4" aria-hidden="true" /></button>}
        </div>
        <p className="absolute bottom-0 left-0 bg-background/80 px-2 py-0.5 text-[11px]">© OpenStreetMap contributors</p>
        <div className="absolute bottom-7 left-1/2 -translate-x-1/2">
          {goal ? <button type="button" onClick={() => go(goal)} className={MAIN_BUTTON}>Go there</button> : <span className="rounded-md bg-background/85 px-3 py-1.5 text-[12px]">Pick a spot to go there</span>}
        </div>
      </div>
    </Sheet>
  );
}

/** Paper by day, slate at night, as on the globe. A canvas cannot read the stylesheet's names by itself. */
function useInk() {
  return useMemo(() => {
    const s = getComputedStyle(document.documentElement);
    const dark = document.documentElement.classList.contains("dark");
    return dark
      ? { ground: "#1a1d21", building: "#3a4048", street: "#6b737d", path: "#4b525a", water: "#274a63", park: "#26382c", text: "#eef1f4", halo: "#111316", me: "#ff8a3d", font: s.getPropertyValue("--font-sans") || "system-ui, sans-serif" }
      : { ground: "#eceae4", building: "#cfcac0", street: "#ffffff", path: "#dcd7cb", water: "#a9cbe0", park: "#cfe0c2", text: "#22262b", halo: "#ffffff", me: "#d9480f", font: s.getPropertyValue("--font-sans") || "system-ui, sans-serif" };
  }, []);
}
