"use client";
// The city page: a canvas that belongs to the engine, and the site's own interface over it.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ENGINE_BASE, loadEngine, unfit, type Game } from "@/lib/drop/engine";
import { wayBack, type Entry } from "@/lib/drop/entry";
import { FRESH, hear, useDropUi, type Panel } from "@/lib/drop/store";
import { nearNotes, useNotes } from "@/lib/drop/notes";
import type { Arrival, Spot } from "@/lib/dropin/url";
import { keyFor } from "@/lib/drop/keys";
import Arriving from "./Arriving";
import Guard from "./Guard";
import Hud from "./Hud";
import NoteTags from "./NoteTags";
import Panels from "./Panels";
import TouchPad from "./TouchPad";

const COARSE = "(pointer: coarse)";
const CALM = "(prefers-reduced-motion: reduce)";
const useMedia = (query: string) =>
  useSyncExternalStore(
    (f) => { const m = matchMedia(query); m.addEventListener("change", f); return () => m.removeEventListener("change", f); },
    () => matchMedia(query).matches,
    () => false,
  );

const QUALITY_KEY = "drop-quality";
export type Quality = "high" | "low";
function firstQuality(phone: boolean): Quality {
  try {
    const kept = localStorage.getItem(QUALITY_KEY);
    if (kept === "high" || kept === "low") return kept;
  } catch { /* storage is off */ }
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
  return phone || memory <= 4 ? "low" : "high";
}

export default function DropCity({ entry }: { entry: Entry }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [game, setGame] = useState<Game | null>(null);
  // What the engine was started with. A new object starts it anew: another quality, or after the card was lost.
  const [run, setRun] = useState<{ spot: Spot; arrival: Arrival; quality: Quality | null }>({ spot: entry.spot, arrival: entry.arrival, quality: null });
  const touch = useMedia(COARSE);
  const calm = useMedia(CALM);
  const phase = useDropUi((s) => s.phase);
  const sources = useDropUi((s) => s.sources);
  const panel = useDropUi((s) => s.panel);
  const lat = useDropUi((s) => s.state?.lat);
  const lon = useDropUi((s) => s.state?.lon);
  const here = lat === undefined || lon === undefined ? null : { lat, lon };
  const { notes, failed: notesFailed } = useNotes(here);
  const near = here ? nearNotes(notes, here) : [];

  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    useDropUi.setState({ ...FRESH });
    const lack = unfit(window);
    if (lack) { useDropUi.setState({ phase: "failed", failure: lack }); return; }
    let live = true;
    let made: Game | null = null;
    const phone = matchMedia(COARSE).matches;
    void (async () => {
      try {
        const engine = await loadEngine();
        if (!live) return;
        made = await engine.mountDrop(target, {
          ...run.spot, arrival: run.arrival, phone, calm: matchMedia(CALM).matches, quality: run.quality ?? firstQuality(phone),
          base: ENGINE_BASE, site: "", time: "day",
          say: (...news) => { if (live) useDropUi.setState((s) => hear(s, news, Date.now())); },
        });
        if (!live) made?.close();
        else setGame(made);
      } catch (e) {
        console.error(e);
        if (live) useDropUi.setState({ phase: "failed", failure: e instanceof Error && /WebGL|WebAssembly/.test(e.message) ? e.message : "The city could not start. The connection may have dropped, or the graphics card is busy." });
      }
    })();
    return () => { live = false; setGame(null); made?.close(); };
  }, [run]);

  useEffect(() => { game?.calm(calm); }, [game, calm]);
  useEffect(() => { game?.sources(sources); }, [game, sources]);

  const back = useCallback(() => {
    // Their own step back, if the map is what they came from: the browser may still have it, just as it was.
    const to = wayBack(entry, game?.pose() ?? null);
    window.location.assign(to);
  }, [entry, game]);

  const restart = useCallback((quality?: Quality) => {
    const p = game?.pose();
    if (quality) try { localStorage.setItem(QUALITY_KEY, quality); } catch { /* storage is off */ }
    // The canvas keeps the drawing context it once had, so the page gives the engine a new one through `run`.
    setRun((r) => ({ spot: p ?? r.spot, arrival: p ? { h: 160, hd: p.hd, p: -50 } : r.arrival, quality: quality ?? r.quality }));
  }, [game]);

  const open = useCallback((panel: Panel | null) => {
    useDropUi.setState((s) => ({ panel: panel === s.panel ? null : panel }));
    if (panel) document.exitPointerLock?.();
    else canvas.current?.focus({ preventScroll: true });
  }, []);
  const pause = useCallback((on: boolean) => { game?.pause(on); if (!on) canvas.current?.focus({ preventScroll: true }); }, [game]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useDropUi.getState();
      const doing = keyFor(e, s);
      if (!doing) return;
      e.preventDefault();
      if (doing === "back") back();
      else if (doing === "close") open(null);
      else if (doing === "pause") pause(!s.paused);
      else if (doing === "sources") useDropUi.setState({ sources: !s.sources });
      else open(doing);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [back, open, pause]);

  // Someone who turns to another tab finds the city as they left it.
  useEffect(() => {
    const onHide = () => { if (document.hidden && useDropUi.getState().phase === "play") game?.pause(true); };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [game]);

  return (
    <main className="fixed inset-0 select-none overflow-hidden bg-background" style={entry.colour ? { backgroundColor: entry.colour } : undefined}>
      <canvas
        // A canvas whose engine was closed cannot be used again, so another run has another canvas.
        key={`${run.quality}:${run.spot.lat}:${run.spot.lon}`}
        ref={canvas}
        tabIndex={0}
        aria-label="The city. W, A, S and D or the arrow keys move you. H shows all keys."
        className={`absolute inset-0 size-full touch-none outline-none transition-opacity duration-500 ${phase === "loading" || phase === "failed" ? "opacity-0" : "opacity-100"}`}
      />
      {phase === "play" ? (
        <>
          <Guard><NoteTags game={game} notes={near} /></Guard>
          {touch && <TouchPad />}
          <Hud touch={touch} back={back} open={open} pause={pause} game={game} restart={() => restart()} />
          {/* Keyed by the panel: one that failed does not keep the others shut. */}
          <Guard key={panel ?? "none"} onFault={() => useDropUi.setState({ panel: null, note: { text: "That panel had a fault and was closed. The city goes on.", at: Date.now() } })}><Panels game={game} notes={near} notesFailed={notesFailed} touch={touch} open={open} back={back} quality={run.quality} restart={restart} /></Guard>
        </>
      ) : (
        <Arriving back={back} skip={() => game?.skip()} retry={() => restart()} />
      )}
    </main>
  );
}
