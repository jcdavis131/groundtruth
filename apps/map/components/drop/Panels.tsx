"use client";
// The panels of the city page, one open at a time.

import { useEffect, useRef, useState } from "react";
import type { Game } from "@/lib/drop/engine";
import { HELP, TOUCH_HELP } from "@/lib/drop/keys";
import type { NearNote } from "@/lib/drop/notes";
import { landingsOf, type Hit } from "@/lib/drop/search";
import { useDropUi, type Panel } from "@/lib/drop/store";
import { atSunClock, compassWord, LOOKS, metres, sunClock, weatherLine } from "@/lib/drop/words";
import DropLinkButton from "@/components/dropin/LinkButton";
import { PLACES } from "@/lib/dropin/places";
import type { Quality } from "@/lib/drop/run";
import MapSheet from "./MapSheet";
import { BUTTON, FOCUS, Key, MAIN_BUTTON, Sheet } from "./bits";

interface Props {
  game: Game | null;
  notes: NearNote[];
  notesFailed: boolean;
  touch: boolean;
  open: (p: Panel | null) => void;
  back: () => void;
  quality: Quality | null;
  restart: (q?: Quality) => void;
}

export default function Panels(p: Props) {
  const panel = useDropUi((s) => s.panel);
  const close = () => p.open(null);
  switch (panel) {
    case "map": return <MapSheet game={p.game} notes={p.notes} onClose={close} />;
    case "search": return <SearchSheet game={p.game} onClose={close} />;
    case "notes": return <NotesSheet notes={p.notes} failed={p.notesFailed} onClose={close} game={p.game} />;
    case "settings": return <SettingsSheet {...p} onClose={close} />;
    case "help": return <HelpSheet touch={p.touch} onClose={close} />;
    case "credits": return <CreditsSheet touch={p.touch} onClose={close} />;
    default: return null;
  }
}

/** Asks only when told to, by Enter or by its button: Nominatim's policy forbids a search that asks while a person types. */
export function SearchSheet({ game, onClose }: { game: Game | null; onClose: () => void }) {
  const [text, setText] = useState("");
  const [asking, setAsking] = useState("");
  const [found, setFound] = useState<{ for: string; hits: Hit[]; areas: boolean; failed: boolean } | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const q = text.trim();
  const search = async () => {
    if (q.length < 2 || asking === q) return;
    running.current?.abort();
    const { signal } = (running.current = new AbortController());
    setAsking(q);
    let answer = { for: q, hits: [] as Hit[], areas: false, failed: true };
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, { signal });
      if (res.ok) answer = { ...answer, ...landingsOf(await res.json()), failed: false };
    } catch { /* said below */ }
    if (signal.aborted) return;
    setFound(answer);
    setAsking("");
  };
  const go = (lat: number, lon: number, hd = 0) => { onClose(); void game?.go(lat, lon, { h: 500, hd, p: -50 }); };
  const row = `flex min-h-11 w-full flex-col items-start justify-center rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-accent ${FOCUS}`;
  const current = q && found?.for === q ? found : null;
  const waits = !!q && asking === q;
  return (
    <Sheet title="Go anywhere" onClose={onClose}>
      <form role="search" onSubmit={(e) => { e.preventDefault(); if (current?.hits[0]) go(current.hits[0].lat, current.hits[0].lon); else if (!current || current.failed) void search(); }}>
        <label htmlFor="drop-search" className="text-[12px] text-muted-foreground">Address, sight or city</label>
        <div className="mt-1 flex gap-2">
          <input id="drop-search" data-first type="search" enterKeyHint="search" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} className={`h-11 w-full min-w-0 select-text rounded-md border border-border bg-background px-3 text-[15px] ${FOCUS}`} />
          <button type="submit" className={MAIN_BUTTON}>{current?.hits.length ? "Go" : "Search"}</button>
        </div>
      </form>
      <div aria-live="polite" className="mt-2">
        {current ? (
          current.hits.length ? (
            <ul>{current.hits.map((h) => (
              <li key={`${h.lat},${h.lon},${h.name}`}><button type="button" className={row} onClick={() => go(h.lat, h.lon)}><span className="font-medium">{h.name.split(",")[0]}</span><span className="text-[12px] text-muted-foreground">{h.name.split(",").slice(1).join(",").trim()}</span></button></li>
            ))}</ul>
          ) : <p className="py-2 text-[13px]">{current.failed ? "The search is not answering. Try again in a moment." : current.areas ? "That is a whole country or region. Type a city in it." : "Nothing found. Try the city's name with it."}</p>
        ) : waits || q.length > 1 ? <p className="py-2 text-[13px] text-muted-foreground">{waits ? "Searching" : "Press Enter or Search."}</p> : (
          <>
            <h3 className="mt-3 text-[12px] text-muted-foreground">Or start here</h3>
            <ul className="mt-1">{PLACES.map((p) => <li key={p.city}><button type="button" className={row} onClick={() => go(p.lat, p.lon, p.hd)}><span><span className="font-medium">{p.city}</span> <span className="text-muted-foreground">{p.at}</span></span></button></li>)}</ul>
          </>
        )}
      </div>
      <p className="mt-3 text-[11px] text-muted-foreground">Search by Nominatim, © OpenStreetMap contributors</p>
    </Sheet>
  );
}

function NotesSheet({ notes, failed, onClose, game }: { notes: NearNote[]; failed: boolean; onClose: () => void; game: Game | null }) {
  return (
    <Sheet title="What is around you" onClose={onClose}>
      {notes.length === 0 && <p className="text-[13px]">{failed ? "The notes are not answering right now." : "No article about anything within 800 metres."}</p>}
      <ul className="space-y-4">
        {notes.slice(0, 20).map((n) => (
          <li key={n.url}>
            <h3 className="text-[13px] font-semibold">{n.title}</h3>
            <p className="text-[12px] text-muted-foreground">{metres(n.d)} {compassWord(n.bearing)}</p>
            {n.text && <p className="mt-1 line-clamp-4 select-text text-[13px] leading-5">{n.text}</p>}
            <p className="mt-1 flex gap-4 text-[13px]">
              <a href={n.url} target="_blank" rel="noreferrer" className={`text-primary underline underline-offset-2 ${FOCUS}`}>Read on Wikipedia</a>
              <button type="button" className={`text-primary underline underline-offset-2 ${FOCUS}`} onClick={() => { onClose(); const p = game?.plan()?.xy(n.lat, n.lon); if (p) void game?.hop(p[0], p[1]); }}>Go there</button>
            </p>
          </li>
        ))}
      </ul>
      {notes.length > 0 && <p className="mt-4 border-t border-border pt-3 text-[11px] text-muted-foreground">Texts from Wikipedia, by its authors, <a href="https://en.wikipedia.org/wiki/Wikipedia:Text_of_the_Creative_Commons_Attribution-ShareAlike_4.0_International_License" target="_blank" rel="noreferrer" className="underline">CC BY-SA 4.0</a>, shortened.</p>}
    </Sheet>
  );
}

function SettingsSheet({ game, onClose, quality, restart, back }: Props & { onClose: () => void }) {
  const sky = useDropUi((s) => s.sky);
  const lat = useDropUi((s) => s.state?.lat);
  const lon = useDropUi((s) => s.state?.lon);
  const sources = useDropUi((s) => s.sources);
  const [kept] = useState<Quality>(() => { try { return localStorage.getItem("drop-quality") === "low" ? "low" : "high"; } catch { return "high"; } });
  const [hour, setHour] = useState<number | null>(null);
  const shown = hour ?? (sky ? Number(sunClock(sky.time, sky.lon).slice(0, 2)) * 60 + Number(sunClock(sky.time, sky.lon).slice(3)) : 720);
  const at = quality ?? kept;
  const choice = `min-h-11 flex-1 rounded-md border border-border px-3 text-[13px] hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground ${FOCUS}`;
  const pick = (mode: "day" | "now") => { setHour(null); game?.time(mode); };
  return (
    <Sheet title="Settings" onClose={onClose}>
      <fieldset>
        <legend className="text-[13px] font-semibold">Light</legend>
        <div className="mt-2 flex gap-2">
          <button type="button" data-first aria-pressed={hour === null && sky?.mode === "now"} onClick={() => pick("now")} className={choice}>As it is now</button>
          <button type="button" aria-pressed={hour === null && sky?.mode === "day"} onClick={() => pick("day")} className={choice}>Always day</button>
        </div>
        <label className="mt-3 block text-[13px]">
          Or pick a time: <span className="tabular-nums">{String(Math.floor(shown / 60)).padStart(2, "0")}:{String(shown % 60).padStart(2, "0")}</span> by the sun
          <input type="range" min={0} max={1425} step={15} value={shown} onChange={(e) => { const m = Number(e.target.value); setHour(m); if (sky) game?.time(atSunClock(Date.now(), sky.lon, m)); }} className={`mt-2 h-11 w-full accent-primary ${FOCUS}`} />
        </label>
        <p className="text-[12px] text-muted-foreground">The sun stands where it does at this place and time. Weather: {weatherLine(sky?.weather ?? null)}{sky?.weather?.source ? `, ${sky.weather.source}` : ""}.</p>
      </fieldset>
      <fieldset className="mt-5 border-t border-border pt-4">
        <legend className="sr-only">Picture</legend>
        <p className="text-[13px] font-semibold">Picture</p>
        <div className="mt-2 flex gap-2">
          <button type="button" aria-pressed={at === "high"} onClick={() => { if (at !== "high") { onClose(); restart("high"); } }} className={choice}>Fine</button>
          <button type="button" aria-pressed={at === "low"} onClick={() => { if (at !== "low") { onClose(); restart("low"); } }} className={choice}>Light</button>
        </div>
        <p className="mt-1.5 text-[12px] text-muted-foreground">Light asks less of a phone or an older computer. Changing it lands you here again.</p>
      </fieldset>
      <label className="mt-5 flex min-h-11 items-center gap-3 border-t border-border pt-4 text-[13px]">
        <input type="checkbox" checked={sources} onChange={(e) => useDropUi.setState({ sources: e.target.checked })} className={`size-4 accent-primary ${FOCUS}`} />
        Colour what is real, estimated and invented
      </label>
      <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
        {lat !== undefined && lon !== undefined && <DropLinkButton spot={{ lat, lon }} className={BUTTON} />}
        <button type="button" onClick={() => { game?.unstick(); onClose(); }} className={BUTTON}>I am stuck</button>
        <button type="button" onClick={back} className={BUTTON}>Back to the globe</button>
      </div>
    </Sheet>
  );
}

function HelpSheet({ touch, onClose }: { touch: boolean; onClose: () => void }) {
  return (
    <Sheet title="Keys and help" onClose={onClose} wide={!touch}>
      {touch && <dl className="space-y-2 text-[13px]">{TOUCH_HELP.map(([k, v]) => <div key={k}><dt className="font-semibold">{k}</dt><dd className="text-muted-foreground">{v}</dd></div>)}</dl>}
      {!touch && (
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {HELP.map((part) => (
            <section key={part.title}>
              <h3 className="text-[13px] font-semibold">{part.title}</h3>
              <dl className="mt-1.5 space-y-1">
                {part.keys.map(([keys, says]) => (
                  <div key={says} className="flex items-baseline gap-2 text-[13px]"><dt className="flex w-[88px] shrink-0 flex-wrap gap-0.5">{keys.map((k) => <Key key={k}>{k}</Key>)}</dt><dd className="text-muted-foreground">{says}</dd></div>
                ))}
              </dl>
            </section>
          ))}
          <p className="text-[12px] text-muted-foreground sm:col-span-2">A game controller works too: left stick moves, right stick looks.</p>
        </div>
      )}
      <button type="button" onClick={onClose} className={`${MAIN_BUTTON} mt-5`}>Go on</button>
    </Sheet>
  );
}

function CreditsSheet({ touch, onClose }: { touch: boolean; onClose: () => void }) {
  const credits = useDropUi((s) => s.credits);
  const us = useDropUi((s) => s.us);
  return (
    <Sheet title="Sources" onClose={onClose}>
      <p className="text-[13px]">The city is built while you play, from open data.</p>
      <ul className="mt-3 space-y-2 text-[13px]">
        {credits.map((c) => <li key={c.text}><a href={c.url} target="_blank" rel="noreferrer" className={`text-primary underline underline-offset-2 ${FOCUS}`}>{c.text}</a></li>)}
        <li>Notes: Wikipedia, CC BY-SA 4.0. Search: Nominatim.</li>
      </ul>
      {!us && <p className="mt-3 text-[13px] text-muted-foreground">Outside the United States there are no open aerial pictures here, and the heights are coarse.</p>}
      <h3 className="mt-5 text-[13px] font-semibold">What is not real</h3>
      <p className="mt-1 text-[13px]">{LOOKS[3].says} {LOOKS[2].says}</p>
      <p className="mt-2 text-[12px] text-muted-foreground">{touch ? "The eye at the top shows it in colour." : "Press E to see it in colour."} Do not use this for navigation or to judge a building.</p>
    </Sheet>
  );
}
