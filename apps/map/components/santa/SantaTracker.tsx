"use client";
// The Santa tracker: his sleigh over the live globe, the way he came, where he lands next, and how
// long until midnight on this device. The route is our own story (lib/santa/route.ts), so nothing
// here is a layer, a record or a source, and the card says so. Everything it adds goes on closing.

import { LocateFixed, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flyTo, homeView } from "@/lib/globe/camera";
import { getCesium, getViewer } from "@/lib/globe/cesium";
import { projectVisible } from "@/lib/globe/project";
import { STOPS, countdown, landsAt, santaAt, yourMidnight, type Santa, type Stop } from "@/lib/santa/route";
import { useSanta } from "@/lib/santa/store";
import { useGlobe } from "@/lib/store/globe";
import Sleigh from "./Sleigh";

/** High enough to see countries, low enough to see him move. */
const HEIGHT = 3_200_000;
const SAYS = ["Ho ho ho!", "Merry Christmas!", "On, Dasher! On, Dancer!", "Is everyone asleep yet?", "Mmm, cookies!"];

const place = (s: Stop) => `${s.name}, ${s.country}`;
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
  return now < midnight ? `${countdown(midnight - now)} until midnight where you are` : "Santa has been to your part of the world!";
}

export default function SantaTracker() {
  const ready = useGlobe((s) => s.ready);
  const [now, setNow] = useState(() => Date.now());
  const [following, setFollowing] = useState(true);
  const [said, setSaid] = useState(-1);
  const sleigh = useRef<HTMLDivElement>(null);
  const flag = useRef<HTMLDivElement>(null);
  /** The camera rides along once its flight to him is done, until a finger or the mouse takes the globe. */
  const riding = useRef(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (said < 0) return;
    const id = setTimeout(() => setSaid(-1), 2500);
    return () => clearTimeout(id);
  }, [said]);

  // Go to him: at the start, and when "Find Santa" is pressed.
  useEffect(() => {
    if (!ready || !following) return;
    const s = santaAt(Date.now());
    flyTo(s.lon, s.lat, { height: HEIGHT, durationS: 2.5, onComplete: () => { riding.current = true; } });
    return () => { riding.current = false; };
  }, [ready, following]);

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
        if (riding.current) {
          viewer.camera.setView({
            destination: C.Cartesian3.fromDegrees(s.lon, s.lat, viewer.camera.positionCartographic.height),
            orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
          });
        }
        put(sleigh.current, projectVisible(viewer, s.lon, s.lat));
        put(flag.current, s.next && s.phase !== "before" ? projectVisible(viewer, s.next.lon, s.next.lat) : null);
      } catch { /* the next frame tries again */ }
    };
    const off = viewer.scene.postRender.addEventListener(draw);
    const letGo = () => setFollowing(false);
    viewer.canvas.addEventListener("pointerdown", letGo);
    return () => {
      off();
      viewer.canvas.removeEventListener("pointerdown", letGo);
      if (viewer.isDestroyed()) return;
      viewer.scene.primitives.remove(points);
      viewer.entities.remove(trail);
      viewer.entities.remove(last);
    };
  }, [ready]);

  const close = () => {
    const { from, stop } = useSanta.getState();
    stop();
    if (from) flyTo(from.lon, from.lat, { height: from.height, pitchDeg: from.pitch, headingDeg: from.heading, durationS: 1.5 });
    else homeView(1.5);
  };

  const s = santaAt(now);
  const midnight = yourMidnight(now);
  const next = nextLine(s, now);
  return (
    <section aria-label="Santa tracker" className="pointer-events-none absolute inset-0 z-40 overflow-hidden">
      <style>{CSS}</style>
      <div aria-hidden className="santa-snow absolute inset-0">
        {FLAKES.map((f, i) => <i key={i} style={{ left: `${f.x}%`, width: f.size, height: f.size, animationDuration: `${f.s}s`, animationDelay: `-${f.late}s` }} />)}
      </div>
      <div ref={flag} style={{ visibility: "hidden" }} aria-hidden className="absolute left-0 top-0">
        <span className="absolute left-0 top-0 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#b3131b]" />
        <span className="absolute left-3 top-1 whitespace-nowrap rounded bg-black/60 px-1.5 py-0.5 text-xs font-semibold text-white">{s.next?.name}</span>
      </div>
      <div ref={sleigh} style={{ visibility: "hidden" }} className="absolute left-0 top-0">
        <button
          type="button"
          aria-label="Say hello to Santa"
          onClick={() => setSaid((n) => (n + 1) % SAYS.length)}
          className="santa-bob pointer-events-auto absolute -left-24 -top-16 w-48 cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-white"
        >
          <Sleigh className={`w-full drop-shadow-[0_0_10px_rgba(255,220,140,.7)] ${s.facesWest ? "" : "-scale-x-100"}`} />
        </button>
        {said >= 0 && (
          <p role="status" className="absolute -top-28 left-0 -translate-x-1/2 whitespace-nowrap rounded-2xl bg-white px-4 py-2 text-lg font-bold text-[#b3131b] shadow-lg">{SAYS[said]}</p>
        )}
      </div>

      <div
        data-hud-occluder
        className="pointer-events-auto absolute inset-x-2 mx-auto max-w-md rounded-2xl border-2 border-white/80 bg-[#7d0f16] p-4 text-white shadow-2xl"
        style={{ bottom: "max(8px, env(safe-area-inset-bottom))" }}
      >
        <h2 aria-live="polite" className="text-xl font-bold leading-tight">{headline(s)}</h2>
        {next && <p className="mt-1 text-lg tabular-nums">{next}</p>}
        <p className="mt-2 text-base font-semibold tabular-nums text-[#ffe3a3]">{midnightLine(now, midnight)}</p>
        <p className="text-sm tabular-nums">
          {s.presents.toLocaleString()} presents, {s.visited} of {STOPS.length} stops
        </p>
        <details className="mt-2 text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-4">When does Santa land where?</summary>
          <ol className="max-h-40 overflow-y-auto pr-2 [scrollbar-width:thin]">
            {STOPS.map((stop, i) => (
              <li key={stop.name} className={`flex justify-between gap-3 py-0.5 ${i < s.visited ? "opacity-60" : ""}`}>
                <span>{i < s.visited ? "✓ " : ""}{place(stop)}</span>
                <span className="shrink-0 tabular-nums">{clock(landsAt(stop, now))}</span>
              </li>
            ))}
          </ol>
          <p className="mt-1 text-xs">Times on your clock.</p>
        </details>
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={() => { setFollowing(false); requestAnimationFrame(() => setFollowing(true)); }}
            className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-white px-4 text-base font-bold text-[#7d0f16] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <LocateFixed aria-hidden className="size-5" />
            Find Santa
          </button>
          <button
            type="button"
            onClick={close}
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
.santa-bob { animation: santa-bob 2.4s ease-in-out infinite; }
@keyframes santa-fall { to { transform: translate(24px, 102vh); } }
@keyframes santa-bob { 50% { transform: translateY(-6px) rotate(1.5deg); } }
@media (prefers-reduced-motion: reduce) { .santa-snow { display: none; } .santa-bob { animation: none; } }
`;
