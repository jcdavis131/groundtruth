"use client";
// The Santa tracker: his sleigh over the live globe, the way he came, where he lands next, and how
// long until midnight on this device. The route is our own story (lib/santa/route.ts), so nothing
// here is a layer, a record or a source, and the card says so. Everything it adds goes on closing.

import { LocateFixed, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flyTo } from "@/lib/globe/camera";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import { projectVisible } from "@/lib/globe/project";
import { closeSanta } from "@/lib/santa/close";
import { TEAM } from "@/lib/santa/art";
import { aim, placeAt, stand } from "@/lib/santa/fx";
import { createRide } from "@/lib/santa/ride";
import { NORTH_POLE, STOPS, along, countdown, eve, landsAt, santaAt, yourMidnight, type Santa, type Stop } from "@/lib/santa/route";
import { useGlobe } from "@/lib/store/globe";
import SantaCanvas from "./SantaCanvas";
import type { Feed } from "./paint";

/** High enough to see countries, low enough to see him move. */
const HEIGHT = 3_200_000;
/** How wide the team is at most, and as a part of the screen. */
const WIDE = { most: 460, part: 0.897 };
/** His highest point above the place on the globe, as a part of that width: the bubble goes over it. */
const TOP = TEAM.anchor[1] / TEAM.w + 0.17;
/** The whole team can be tapped, Rudolph too, and the free corners round it still turn the globe. */
const TAP: CSSProperties = {
  width: "var(--santa)",
  height: `calc(var(--santa) * ${(TEAM.h / TEAM.w).toFixed(4)})`,
  left: `calc(var(--santa) * ${(-TEAM.anchor[0] / TEAM.w).toFixed(4)})`,
  top: `calc(var(--santa) * ${(-TEAM.anchor[1] / TEAM.w - 0.13).toFixed(4)})`,
  transformOrigin: `${((100 * TEAM.anchor[0]) / TEAM.w).toFixed(2)}% 50%`,
  clipPath: "polygon(0 0, 12% 0, 52% 16%, 68% 8%, 100% 12%, 100% 100%, 72% 100%, 44% 62%, 0 38%)",
};
const SAYS = ["Ho ho ho!", "Merry Christmas!", "On, Dasher! On, Dancer!", "Is everyone asleep yet?", "Mmm, cookies!"];

const place = (s: Stop) => (s.name === s.country ? s.name : `${s.name}, ${s.country}`);
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** What the card says he is doing. */
export function headline(s: Santa): string {
  if (s.phase === "before") return "Santa is getting ready at the North Pole";
  if (s.phase === "home") return "Santa is home at the North Pole. Merry Christmas!";
  if (s.phase === "stop") return `Santa is in ${place(s.last!)}!`;
  return s.next ? `Santa is flying to ${place(s.next)}` : "Santa is flying home to the North Pole";
}

export function nextLine(s: Santa, now: number): string | null {
  if (s.nextAt == null) return null;
  const left = countdown(s.nextAt - now);
  if (s.phase === "before") return `Take-off in ${left}`;
  if (s.phase === "fly") return `Lands in ${left}`;
  return s.next ? `Next: ${place(s.next)}, in ${left}` : `Home in ${left}`;
}

export function midnightLine(now: number, midnight: number): string {
  if (now < midnight) return `${countdown(midnight - now)} until Christmas Day where you are`;
  return now < midnight + 86_400_000 ? "It is Christmas Day where you are!" : "Merry Christmas!";
}

/** The room on the screen, and where the ride's camera stands so that he fits into it. */
function createRoom() {
  let [w, h, cardTop, santa] = [1280, 800, 800, WIDE.most];
  return {
    santa: () => santa,
    width: () => w,
    measure(all: HTMLElement, card: HTMLElement) {
      [w, h, cardTop] = [all.clientWidth, all.clientHeight, card.offsetTop];
      // On a low screen he is smaller, so that he fits above the card.
      santa = Math.max(150, Math.min(WIDE.most, w * WIDE.part, 0.84 * h - 153));
      all.style.setProperty("--santa", `${santa}px`);
    },
    /** How far right of the middle, and above it, he is to be. */
    aside(west: boolean): [right: number, up: number] {
      const p = placeAt({ w, h }, cardTop, santa, TEAM.anchor[0] / TEAM.w, west);
      return [p.x - w / 2, h / 2 - p.y];
    },
    camera(at: { lon: number; lat: number }, [right, up]: [number, number], height: number) {
      const fovy = (getViewer()?.camera.frustum as { fovy?: number } | undefined)?.fovy ?? 1;
      return stand(at.lon, at.lat, right, up, h, height, fovy);
    },
  };
}

export default function SantaTracker() {
  const ready = useGlobe((s) => s.ready);
  const [now, setNow] = useState(() => Date.now());
  const [said, setSaid] = useState<string | null>(null);
  const hellos = useRef(0);
  const [listOpen, setListOpen] = useState(false);
  const [room] = useState(createRoom);
  const [ride] = useState(() => createRide((landed) => {
    const s = santaAt(Date.now());
    const [lon, lat] = room.camera(s, room.aside(s.facesWest), HEIGHT);
    flyTo(lon, lat, { height: HEIGHT, durationS: 2.5, onComplete: landed });
  }));
  const feed = useRef<Feed>({ west: true, pitch: 0, mode: "rest", shown: false, taps: 0 });
  const whole = useRef<HTMLElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const sleigh = useRef<HTMLDivElement>(null);
  const flag = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!said) return;
    const id = setTimeout(() => setSaid(null), 2500);
    return () => clearTimeout(id);
  }, [said]);

  // The button that opened this is hidden now, so the keyboard goes on from the card.
  useEffect(() => { card.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    const [all, low] = [whole.current, card.current];
    if (!all || !low) return;
    const measure = () => room.measure(all, low);
    measure();
    const size = new ResizeObserver(measure);
    size.observe(all);
    size.observe(low);
    return () => size.disconnect();
  }, [room]);

  useEffect(() => {
    const viewer = getViewer();
    if (!ready || !viewer) return;
    const C = getCesium();
    const at = (p: { lon: number; lat: number }) => C.Cartesian3.fromDegrees(p.lon, p.lat);
    const gold = C.Color.fromCssColorString("#f2c14e");
    const points = viewer.scene.primitives.add(new C.PointPrimitiveCollection());
    const dots = STOPS.map((s) => points.add({ position: at(s), pixelSize: 5, color: C.Color.WHITE.withAlpha(0.55) }));
    const trail = viewer.entities.add({ polyline: { width: 3, material: gold.withAlpha(0.7), arcType: C.ArcType.GEODESIC, positions: [] } });
    const last = viewer.entities.add({ polyline: { width: 3, material: gold.withAlpha(0.7), arcType: C.ArcType.GEODESIC, positions: new C.CallbackProperty(() => {
      const s = santaAt(Date.now());
      return s.last && s.phase === "fly" ? [at(s.last), at(s)] : [];
    }, false) } });
    let drawn = -1;
    let aside: [number, number] | null = null;
    const put = (el: HTMLDivElement | null, p: { x: number; y: number } | null) => {
      if (!el) return;
      el.style.visibility = p ? "visible" : "hidden";
      if (p) el.style.transform = `translate(${p.x}px, ${p.y}px)`;
    };
    // Cesium stops drawing when a listener throws, so this one never may.
    const draw = () => {
      try {
        const s = santaAt(Date.now());
        if (s.visited !== drawn) {
          drawn = s.visited;
          dots.forEach((d, i) => { d.color = i < drawn ? gold : C.Color.WHITE.withAlpha(0.55); d.pixelSize = i < drawn ? 7 : 5; });
          trail.polyline!.positions = new C.ConstantProperty(drawn > 1 ? STOPS.slice(0, drawn).map(at) : []);
        }
        if (ride.riding()) {
          const height = viewer.camera.positionCartographic.height;
          const [right, up] = room.aside(s.facesWest);
          aside = aside ? [aside[0] + (right - aside[0]) * 0.06, aside[1] + (up - aside[1]) * 0.06] : [right, up];
          const [lon, lat] = room.camera(s, aside, height);
          viewer.camera.setView({
            destination: C.Cartesian3.fromDegrees(lon, lat, height),
            orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
          });
        } else aside = null;
        const here = projectVisible(viewer, s.lon, s.lat);
        const way = along(s, s.next ?? NORTH_POLE, 0.05);
        const ahead = projectVisible(viewer, way[0], way[1]);
        const f = feed.current;
        f.shown = here != null;
        f.mode = s.phase === "fly" || s.phase === "stop" ? s.phase : "rest";
        const to = aim(here && ahead ? ahead.x - here.x : 0, here && ahead ? ahead.y - here.y : 0, f.west);
        f.west = ride.riding() || f.mode === "rest" ? s.facesWest : to.west;
        f.pitch = to.pitch;
        put(sleigh.current, here);
        if (here) {
          // Over his hat, or in the free corner under the reindeer when there is no room above.
          const over = here.y - TOP * room.santa();
          const x = over > 50 ? here.x : here.x + (f.west ? -0.42 : 0.42) * room.santa();
          put(bubble.current, { x: Math.max(132, Math.min(room.width() - 132, x)), y: over > 50 ? over : here.y });
        } else put(bubble.current, null);
        const goal = s.next && s.phase !== "before" ? projectVisible(viewer, s.next.lon, s.next.lat) : null;
        put(flag.current, goal);
        if (flag.current && here && goal) {
          // Its name does not show through the reindeer.
          const [x, y] = [((goal.x - here.x) * (f.west ? -1 : 1)) / room.santa(), (goal.y - here.y) / room.santa()];
          flag.current.style.opacity = x > -0.35 && x < 0.85 && y > -0.62 && y < -0.05 ? "0" : "1";
        }
      } catch { /* the next frame tries again */ }
    };
    const off = viewer.scene.postRender.addEventListener(draw);
    const canvas = viewer.canvas;
    canvas.addEventListener("pointerdown", ride.stop);
    ride.start();
    return () => {
      ride.stop();
      off();
      canvas.removeEventListener("pointerdown", ride.stop);
      if (viewer.isDestroyed()) return;
      viewer.scene.primitives.remove(points);
      viewer.entities.remove(trail);
      viewer.entities.remove(last);
    };
  }, [ready, ride, room]);

  const s = santaAt(now);
  const midnight = yourMidnight(now);
  const next = nextLine(s, now);
  const start = eve(now);
  const times = useMemo(() => STOPS.map((stop) => clock(landsAt(stop, start))), [start]);
  return (
    <section
      ref={whole}
      aria-label="Santa tracker"
      className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
      style={{ "--santa": `min(${WIDE.most}px, ${WIDE.part * 100}vw)` } as CSSProperties}
    >
      <style>{CSS}</style>
      <div aria-hidden className="santa-snow absolute inset-0">
        {FLAKES.map((f, i) => <i key={i} style={{ left: `${f.x}%`, width: f.size, height: f.size, animationDuration: `${f.s}s`, animationDelay: `-${f.late}s` }} />)}
      </div>
      <div ref={flag} style={{ visibility: "hidden" }} aria-hidden className="absolute left-0 top-0 transition-opacity duration-300">
        <span className="absolute left-0 top-0 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#b3131b]" />
        <span className="absolute left-3 top-1 whitespace-nowrap rounded bg-black/60 px-1.5 py-0.5 text-xs font-semibold text-white">{s.next?.name}</span>
      </div>
      <div ref={sleigh} style={{ visibility: "hidden" }} className="absolute left-0 top-0">
        <SantaCanvas feed={feed} west={s.facesWest} />
        <button
          type="button"
          aria-label="Say hello to Santa"
          onClick={() => { setSaid(SAYS[hellos.current++ % SAYS.length]); feed.current.taps++; }}
          className="pointer-events-auto absolute cursor-pointer outline-none focus-visible:bg-white/25"
          style={{ ...TAP, transform: s.facesWest ? undefined : "scaleX(-1)" }}
        />
      </div>
      <div ref={bubble} style={{ visibility: "hidden" }} className="absolute left-0 top-0">
        {said && (
          <p role="status" className="absolute bottom-0 left-0 -translate-x-1/2 whitespace-nowrap rounded-2xl bg-white px-4 py-2 text-lg font-bold text-[#b3131b] shadow-lg">{said}</p>
        )}
      </div>

      <div
        ref={card}
        tabIndex={-1}
        data-hud-occluder
        className="pointer-events-auto absolute inset-x-2 mx-auto max-w-md rounded-2xl border-2 border-white/80 bg-[#7d0f16] p-4 text-white shadow-2xl outline-none"
        style={{ bottom: "max(8px, env(safe-area-inset-bottom))" }}
      >
        <h2 aria-live="polite" className="text-xl font-bold leading-tight">{headline(s)}</h2>
        {next && <p className="mt-1 text-lg tabular-nums">{next}</p>}
        <p className="mt-2 text-base font-semibold tabular-nums text-[#ffe3a3]">{midnightLine(now, midnight)}</p>
        <p className="text-sm tabular-nums">
          {s.presents.toLocaleString()} presents, {s.visited} of {STOPS.length} stops
        </p>
        <details className="mt-2 text-sm" onToggle={(e) => setListOpen(e.currentTarget.open)}>
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-4">When does Santa land where?</summary>
          {listOpen && (
            <ol tabIndex={0} aria-label="All stops" className="max-h-40 overflow-y-auto pr-2 [scrollbar-width:thin]">
              {STOPS.map((stop, i) => (
                <li key={stop.name} className={`flex justify-between gap-3 py-0.5 ${i < s.visited ? "opacity-70" : ""}`}>
                  <span>{i < s.visited ? "✓ " : ""}{place(stop)}</span>
                  <span className="shrink-0 tabular-nums">{times[i]}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="mt-1 text-xs">Times on your clock.</p>
        </details>
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={ride.start}
            className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-white px-4 text-base font-bold text-[#7d0f16] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <LocateFixed aria-hidden className="size-5" />
            Find Santa
          </button>
          <button
            type="button"
            onClick={closeSanta}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border-2 border-white/80 px-4 text-base font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <X aria-hidden className="size-5" />
            Back to the map
          </button>
        </div>
        <p className="mt-2 text-xs opacity-90">A Christmas story from our elves, not one of this map&apos;s data sources.</p>
      </div>
    </section>
  );
}

const FLAKES = Array.from({ length: 26 }, (_, i) => ({ x: (i * 37) % 100, size: 3 + (i % 4), s: 9 + ((i * 5) % 9), late: (i * 7) % 17 }));

const CSS = `
.santa-snow i { position: absolute; top: -8px; border-radius: 50%; background: #fff; opacity: .7; animation: santa-fall linear infinite; }
@keyframes santa-fall { to { transform: translate(24px, 102vh); } }
@media (prefers-reduced-motion: reduce) { .santa-snow { display: none; } }
`;
