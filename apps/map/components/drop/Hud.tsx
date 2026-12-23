"use client";
// What stays on the picture while playing: where you are, how you move, what you can do right now, who the city is from.

import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Eye, HelpCircle, Map as MapIcon, MapPin, Pause, Play, Search, Settings, X } from "lucide-react";
import { BOAT, CAR, FOOT, HELI, KITE, PLANE, type DropState, type Game, type Travel } from "@/lib/drop/engine";
import { useDistrict } from "@/lib/drop/notes";
import { useDropUi, type Panel } from "@/lib/drop/store";
import { compassWord, districtOf, heightFrom, LOOKS, sayLine, sunClock, troubleLine } from "@/lib/drop/words";
import { BUTTON, FOCUS, Key, MAIN_BUTTON } from "./bits";

const NOTE_MS = 7000;
/** In a low window the open list of ways takes the row the messages have. */
const LOW_HIDDEN = "[@media(max-height:520px)]:hidden";

export default function Hud({ touch, back, open, pause, game, restart, children }: {
  touch: boolean; back: () => void; open: (p: Panel | null) => void; pause: (on: boolean) => void; game: Game | null; restart: () => void;
  /** The open panel: it has the room under the tools, so it never lies on the button it came from. */
  children?: ReactNode;
}) {
  const { state, sky, credits, sources, paused, panel, lost } = useDropUi();
  const [ways, setWays] = useState(false);
  const here = state ? { lat: state.lat, lon: state.lon } : null;
  const district = districtOf(useDistrict(here), state?.street ?? null);
  const tool = `grid h-11 w-11 max-sm:landscape:w-10 place-items-center rounded-md text-foreground hover:bg-accent aria-pressed:bg-primary aria-pressed:text-primary-foreground ${FOCUS}`;
  const tools: [Panel, string, string, typeof MapIcon][] = [["map", "Map", "M", MapIcon], ["search", "Search a place", "L", Search], ["notes", "What is around", "N", MapPin], ["settings", "Settings", "O", Settings], ["help", "Keys and help", "H", HelpCircle]];
  const open_ = panel !== null || sources;
  const row = touch ? "flex-col gap-5 landscape:flex-row landscape:gap-2 sm:flex-row sm:gap-2" : "justify-between gap-2 max-sm:portrait:flex-col max-sm:portrait:justify-start";
  return (
    <div className="pointer-events-none absolute inset-0 z-20 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]">
      {/* One thing under the other: what grows pushes the rest down and never lies on it. */}
      <div className="relative flex size-full flex-col">
        {/* On a touch screen the engine draws View in the top right corner and reads the fingers there: nothing may lie on it. */}
        <header className={`flex shrink-0 items-start pl-2 pt-2 ${row} ${touch ? "pr-[88px]" : "pr-2 sm:pl-3 sm:pr-3 sm:pt-3"}`}>
          <div className="hud-panel pointer-events-auto flex min-w-0 max-w-full items-stretch">
            <button type="button" onClick={back} aria-label="Back to the globe" title="Back to the globe" className={`grid min-h-11 w-11 shrink-0 place-items-center border-r border-border text-foreground hover:bg-accent ${FOCUS}`}>
              <ArrowLeft className="size-4" aria-hidden="true" />
            </button>
            <div className="min-w-0 px-3 py-1.5 max-sm:landscape:px-2" data-sign>
              {/* A long name takes a second line; the way one looks is always there in full, the district gives way. */}
              <p className="hud-display line-clamp-2 break-words text-[14px] font-semibold leading-5">{state?.street ?? "Off the street"}</p>
              <div className="flex text-[12px] leading-4 text-muted-foreground">
                {state && <span className="shrink-0">facing {compassWord(state.heading)}</span>}
                {district && <span data-may-cut className="min-w-0 truncate">{state && "\u00a0· "}{district}</span>}
              </div>
            </div>
          </div>
          <nav aria-label="City" className="hud-panel pointer-events-auto flex shrink-0 p-0.5">
            {tools.map(([id, name, key, Icon]) => (
              <button key={id} type="button" aria-label={name} title={touch ? name : `${name} (${key})`} aria-pressed={panel === id} onClick={() => open(id)} className={tool}><Icon className="size-[18px]" aria-hidden="true" /></button>
            ))}
            <button type="button" aria-label="What is real?" title={touch ? "What is real?" : "What is real? (E)"} aria-pressed={sources} onClick={() => useDropUi.setState({ sources: !sources, ...(touch && { panel: null }) })} className={tool}><Eye className="size-[18px]" aria-hidden="true" /></button>
            <button type="button" aria-label={paused ? "Go on" : "Pause"} title={touch ? "Pause" : "Pause (P)"} onClick={() => pause(!paused)} className={tool}>{paused ? <Play className="size-[18px]" aria-hidden="true" /> : <Pause className="size-[18px]" aria-hidden="true" />}</button>
          </nav>
        </header>

        <div className="relative min-h-0 flex-1">
          <div className={`absolute inset-x-2 bottom-7 top-2 flex flex-col items-center gap-2 sm:inset-x-3 ${touch ? "right-[120px] sm:right-[124px]" : ""} ${sources ? "sm:flex-row sm:items-start landscape:flex-row landscape:items-start" : ""} ${ways ? LOW_HIDDEN : ""}`}>
            {sources && !(touch && panel) && <RealKey game={game} touch={touch} />}
            <div className={`flex w-full min-w-0 flex-col items-center gap-2 ${!touch && panel ? "lg:pr-[372px] max-lg:hidden" : ""} ${touch && panel ? "hidden" : ""} ${touch && sources ? "max-sm:landscape:hidden" : ""} ${touch ? "max-sm:landscape:items-start" : ""}`}>
              <Word touch={touch} />
              {touch && !open_ && <FirstHelp touch open={open} />}
            </div>
          </div>
          {!touch && (
            <div className={`absolute bottom-9 left-3 right-3 flex flex-col items-start gap-2 max-sm:left-2 max-sm:right-2 ${panel ? "max-lg:hidden" : ""}`}>
              {!open_ && <div className="self-center"><FirstHelp touch={false} open={open} /></div>}
              <Moving />
              <TravelBar game={game} />
            </div>
          )}
          {touch && !panel && <TravelMenu game={game} on={ways} setOn={setWays} />}
          {children}
        </div>

        {/* Always there, never behind a button: whose data this is, and that the rest is made up. */}
        <footer className="pointer-events-auto absolute bottom-0 right-0 flex max-w-full items-center gap-2 bg-background/75 px-2 py-0.5 text-[11px] leading-4 text-foreground">
          <span className="truncate">
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="hover:underline">© OpenStreetMap contributors</a>
            <span> · fronts invented{state?.level === "level" ? " · ground made level" : ""}</span>
            <span className="max-sm:hidden">{credits.length > 1 ? " · heights, pictures, weather and aircraft from open services" : ""}</span>
          </span>
          <button type="button" onClick={() => open("credits")} className={`-mt-3 min-h-7 shrink-0 px-1 pt-3 font-medium text-primary underline underline-offset-2 ${FOCUS}`}>Sources</button>
          {sky?.moved && <span className="shrink-0 max-sm:hidden">Light of {sunClock(sky.time, sky.lon)}</span>}
        </footer>

        {(lost || (paused && !panel)) && (
          <div className="pointer-events-auto absolute inset-0 z-40 grid place-items-center overflow-y-auto bg-background/50 p-4">
            <section role="dialog" aria-label={lost ? "Stopped" : "Paused"} className="hud-panel w-full max-w-xs p-5 text-center">
              <h2 className="hud-display text-lg font-semibold">{lost ? "The picture stopped" : "Paused"}</h2>
              {lost && <p className="mt-1 text-[13px] text-muted-foreground">The browser took the graphics card away from this page. Your place is kept.</p>}
              <div className="mt-4 flex flex-col gap-2">
                <button type="button" autoFocus onClick={lost ? restart : () => pause(false)} className={MAIN_BUTTON}>{lost ? "Start again here" : "Go on"}</button>
                {!lost && <button type="button" onClick={() => open("help")} className={BUTTON}>Keys and help</button>}
                <button type="button" onClick={back} className={BUTTON}>Back to the globe</button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

/** One line in the middle: what you can do now, what the engine or a service has to say. */
function Word({ touch }: { touch: boolean }) {
  const { state, note, troubles } = useDropUi();
  const [now, setNow] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const online = useOnline();
  const says = sayLine({ online, engine: state?.note, trouble: troubleLine(troubles, state?.loaded ?? 1, now, online), note: note && now - note.at < NOTE_MS + note.text.length * 40 ? note.text : null });
  return (
    <>
      <p role="status" className={says ? "hud-panel max-w-md px-4 py-2 text-center text-[13px]" : "sr-only"}>{says}</p>
      {state?.offer && <p className="hud-panel flex items-center gap-2 px-3 py-1.5 text-[13px] font-medium max-sm:hidden">{!touch && <Key>Q</Key>}{state.offer}</p>}
    </>
  );
}

function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    f();
    window.addEventListener("online", f);
    window.addEventListener("offline", f);
    return () => { window.removeEventListener("online", f); window.removeEventListener("offline", f); };
  }, []);
  return online;
}

function Moving() {
  const state = useDropUi((s) => s.state);
  if (!state || (state.mode === "walk" && state.gait !== "kite")) return null;
  const up = state.mode === "car" || state.mode === "boat" ? undefined : state.height;
  return (
    <p className="hud-panel w-fit px-3 py-1.5 text-[13px] tabular-nums">
      <span className="font-semibold">{state.kmh} km/h</span>
      {up !== undefined && <span className="ml-3">{up} m up</span>}
      {(state.stalled ?? 0) > 0.5 && <span className="ml-3 font-semibold text-destructive">Stall</span>}
    </p>
  );
}

const WAYS: [Travel, string, string][] = [[FOOT, "On foot", "Q"], [CAR, "Car", "G"], [PLANE, "Plane", "F"], [HELI, "Helicopter", "X"], [KITE, "Kite", "K"], [BOAT, "Boat", "B"]];
const MODE: Record<string, Travel> = { walk: FOOT, car: CAR, plane: PLANE, heli: HELI, boat: BOAT };
const ridden = (s: DropState | null): Travel => (s?.gait === "kite" ? KITE : (MODE[s?.mode ?? "walk"] ?? FOOT));

function useTravel(game: Game | null) {
  return (how: Travel) => {
    game?.travel(how); // a refusal changes nothing, and the engine says why in a note
  };
}

function TravelBar({ game }: { game: Game | null }) {
  const now = useDropUi((s) => ridden(s.state));
  const go = useTravel(game);
  return (
    <div role="group" aria-label="How to travel" className="hud-panel pointer-events-auto flex w-fit max-w-full flex-wrap p-0.5">
      {WAYS.map(([how, name, key]) => (
        <button key={name} type="button" aria-pressed={now === how} onClick={() => go(how)} className={`flex min-h-9 items-center gap-1.5 rounded-md px-3 text-[13px] hover:bg-accent aria-pressed:bg-primary aria-pressed:text-primary-foreground max-sm:px-2 ${FOCUS}`}>
          {name}{how !== FOOT && <span aria-hidden="true" className="max-sm:hidden"><Key>{key}</Key></span>}
        </button>
      ))}
    </div>
  );
}

/** On a touch screen the row would lie under the thumbs, so it opens on demand at the top. */
function TravelMenu({ game, on, setOn }: { game: Game | null; on: boolean; setOn: (on: boolean) => void }) {
  const now = useDropUi((s) => ridden(s.state));
  const kmh = useDropUi((s) => s.state?.kmh ?? 0);
  const go = useTravel(game);
  const item = `min-h-11 min-w-11 shrink-0 rounded-md px-3 text-[13px] hover:bg-accent [@media(max-height:520px)]:px-2 ${FOCUS}`;
  // Under the View button the engine draws. A low window has no room above the round buttons, so there the ways lie in a row beside it.
  return (
    <div className="pointer-events-none absolute right-2 top-[22px] flex w-[104px] flex-col gap-1 [@media(max-height:520px)]:w-auto [@media(max-height:520px)]:flex-row-reverse">
      <div className="hud-panel pointer-events-auto flex p-0.5 [@media(max-height:520px)]:w-[104px]">
        <button type="button" aria-expanded={on} onClick={() => setOn(!on)} className={`flex-1 font-medium ${item}`}>{now === FOOT ? "Travel" : `${kmh} km/h`}</button>
      </div>
      {on && (
        <div role="group" aria-label="How to travel" className="hud-panel pointer-events-auto flex flex-col p-0.5 [@media(max-height:520px)]:flex-row">
          {WAYS.map(([how, name]) => (
            <button key={name} type="button" aria-pressed={now === how} onClick={() => { go(how); setOn(false); }} className={`aria-pressed:bg-primary aria-pressed:text-primary-foreground ${item}`}>{name}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The key to the coloured view, and what the building in the middle of the picture is made from. The city goes on beside it, so a thumb passes through. */
function RealKey({ game, touch }: { game: Game | null; touch: boolean }) {
  const us = useDropUi((s) => s.us);
  useDropUi((s) => s.state);
  const seen = game?.lookingAt() ?? null;
  const long = "text-muted-foreground max-sm:hidden [@media(max-height:560px)]:hidden";
  return (
    <section aria-label="What is real?" className={`hud-panel w-full max-w-[280px] shrink-0 pb-3 pl-3 pr-1 sm:w-[264px] ${touch ? "pointer-events-none" : "pointer-events-auto max-h-[calc(100%-96px)] overflow-y-auto"}`}>
      <div className="flex items-center justify-between">
        <h2 className="hud-display text-[13px] font-semibold">What is real?</h2>
        <button type="button" onClick={() => useDropUi.setState({ sources: false })} aria-label="Close what is real?" className={`pointer-events-auto grid size-11 place-items-center text-muted-foreground hover:text-foreground ${FOCUS}`}>
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <ul className="space-y-1.5 pr-2">
        {LOOKS.map((l) => (
          <li key={l.id} className="flex gap-2 text-[12px] leading-4">
            <span aria-hidden="true" className="mt-0.5 size-3 shrink-0 rounded-[2px] border border-foreground/40" style={{ backgroundColor: l.colour }} />
            <span><strong className="font-semibold">{l.title}.</strong> <span className={long}>{l.says}</span></span>
          </li>
        ))}
      </ul>
      {!us && <p className={`mt-2 pr-2 text-[12px] ${long}`}>Here the ground comes from coarse worldwide heights.</p>}
      {seen && <p className="mr-2 mt-2 border-t border-border pt-2 text-[12px]">Ahead: {seen.name || "a building"}, {Math.round(seen.top - seen.base)} m, {heightFrom(seen.src)}{seen.year ? `, built ${seen.year}` : ""}.</p>}
    </section>
  );
}

const SEEN_KEY = "drop-help-seen";

/** The very first time: four things to know, gone at the first step. A thumb that looks around passes through it; only its buttons take a touch. */
function FirstHelp({ touch, open }: { touch: boolean; open: (p: Panel) => void }) {
  const [on, setOn] = useState(() => { try { return !localStorage.getItem(SEEN_KEY); } catch { return true; } });
  const busy = useDropUi((s) => s.panel !== null || s.paused);
  // For good: it must not come back over the view each time the player stands still.
  useEffect(() => useDropUi.subscribe((s) => {
    if ((s.state?.kmh ?? 0) <= 3) return;
    setOn(false);
    try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* storage is off */ }
  }), []);
  if (!on || busy) return null;
  return (
    <section aria-label="How to move" className={`hud-panel pointer-events-none max-w-full p-4 [@media(max-height:360px)]:p-3 ${touch ? "w-[300px]" : "w-[340px]"}`}>
      <h2 className="hud-display text-[15px] font-semibold">You are here</h2>
      {touch ? (
        <p className="mt-1 text-[13px] text-muted-foreground">Left thumb walks, right thumb looks. Travel gives you a car, a helicopter, a plane.</p>
      ) : (
        <p className="mt-1.5 text-[13px] leading-6 text-muted-foreground"><Key>W</Key> <Key>A</Key> <Key>S</Key> <Key>D</Key> walk, mouse or arrows look, <Key>G</Key> car, <Key>F</Key> plane, <Key>E</Key> what is real</p>
      )}
      <div className="pointer-events-auto mt-3 flex w-fit gap-2">
        <button type="button" onClick={() => { setOn(false); try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* storage is off */ } }} className={MAIN_BUTTON}>Go</button>
        <button type="button" onClick={() => open("help")} className={BUTTON}>{touch ? "How it works" : "All keys"}</button>
      </div>
    </section>
  );
}
