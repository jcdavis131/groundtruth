"use client";

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CarFront, CircleStop, Download, Gamepad2, LocateFixed, Map, Pause, Play, RefreshCw, RotateCcw, X, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import FadeContent from "@/components/react-bits/FadeContent";
import { formatLatLon, haversine } from "@/lib/globe/geo";
import { useNow } from "@/lib/hooks/useNow";
import { closeLiveWorld, downloadLiveWorld, frameLiveWorld, refreshLiveWorld, startLiveWorld } from "@/lib/liveWorld/actions";
import { connectNativeWorld, nativeWorldAvailable, type NativeLinkStatus } from "@/lib/liveWorld/nativeLink";
import { useLiveWorldSession, type DriveControl } from "@/lib/liveWorld/session";
import { buildingReceipt } from "@/lib/liveWorld/buildingReceipt";
import { SCENE_BACKUP_NOTE, SCENE_BUILDINGS_BACKUP_NOTE, SCENE_BUILDINGS_CACHED_NOTE, SCENE_BUILDINGS_UNAVAILABLE_NOTE, SCENE_CACHED_NOTE } from "@/lib/liveWorld/sceneNotices";
import { readLiveWorldWeather, useWorldModel } from "@/lib/liveWorld/store";
import type { TerrainGrid } from "@/lib/liveWorld/terrain";
import { pavementPlan, sceneRoads } from "@/lib/liveWorld/terrainRender";

const focus = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
// The shared mobile sheet sets an unlayered 32 px minimum on its buttons.
const touchTarget = "min-h-[44px]! min-w-[44px]!";
const button = `inline-flex ${touchTarget} items-center justify-center gap-1.5 rounded-md border border-border px-2 text-xs font-medium text-foreground hover:bg-accent aria-pressed:border-primary aria-pressed:text-primary disabled:opacity-50 ${focus}`;
const clock = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hourCycle: "h23" });

function moment(timestamp: number) { return `${clock.format(timestamp)} UTC`; }

export const PRACTICE_SCENE_KEY = "arxiviq.practice.scene.v1";
export const PRACTICE_SCENE_URL = "/practice/index.html?scene=atlas";

/** Stash only the ready scene itself — no layers, credentials or user data. */
export function stashPracticeScene(scene: unknown, storage?: Pick<Storage, "setItem">): boolean {
  if (!scene || typeof scene !== "object" || (scene as { schema?: unknown }).schema !== "arxiviq.scene/2") return false;
  try {
    (storage ?? window.sessionStorage).setItem(PRACTICE_SCENE_KEY, JSON.stringify(scene));
    return true;
  } catch {
    return false;
  }
}

function gridSpacing(grid: TerrainGrid) {
  const [west, south, east, north] = grid.bbox;
  const lat = (south + north) / 2;
  const eastWest = Math.round(haversine(lat, west, lat, east) / (grid.width - 1));
  const northSouth = Math.round(haversine(south, west, north, west) / (grid.height - 1));
  return eastWest === northSouth ? `${eastWest} m grid` : `${eastWest} × ${northSouth} m grid`;
}

function HoldButton({ control, label, icon: Icon, disabled }: { control: DriveControl; label: string; icon: LucideIcon; disabled: boolean }) {
  const active = useLiveWorldSession((state) => state.pending[control].length > 0);
  const hold = useLiveWorldSession((state) => state.hold);

  return (
    <button
      type="button"
      data-world-control
      disabled={disabled}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        hold(control, `pointer:${event.pointerId}`, true);
      }}
      onPointerUp={(event) => hold(control, `pointer:${event.pointerId}`, false)}
      onPointerCancel={(event) => hold(control, `pointer:${event.pointerId}`, false)}
      onLostPointerCapture={(event) => hold(control, `pointer:${event.pointerId}`, false)}
      onKeyDown={(event) => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        hold(control, "control-key", true);
      }}
      onKeyUp={(event) => {
        if (event.key === " " || event.key === "Enter") hold(control, "control-key", false);
      }}
      onBlur={() => hold(control, "control-key", false)}
      className={`${button} touch-none ${active ? "bg-accent text-primary" : ""}`}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" /> {label}
    </button>
  );
}

function Meter() {
  const speed = useLiveWorldSession((state) => Math.round((state.drive?.speedMps ?? 0) * 3.6));
  const distance = useLiveWorldSession((state) => Math.floor((state.drive?.distanceM ?? 0) / 5) * 5);
  const time = useLiveWorldSession((state) => Math.floor(state.drive?.seconds ?? 0));
  return (
    <dl className="grid grid-cols-3 gap-2 rounded-md border border-border bg-background/55 p-2 text-xs">
      <div><dt className="text-muted-foreground">Speed</dt><dd className="font-medium tabular-nums text-foreground">{speed} km/h</dd></div>
      <div><dt className="text-muted-foreground">Distance</dt><dd className="font-medium tabular-nums text-foreground">{distance.toLocaleString()} m</dd></div>
      <div><dt className="text-muted-foreground">Drive time</dt><dd className="font-medium tabular-nums text-foreground">{Math.floor(time / 60)}:{String(time % 60).padStart(2, "0")}</dd></div>
    </dl>
  );
}

function Sources() {
  const layers = useWorldModel((state) => state.frame?.layers);
  const scene = useLiveWorldSession((state) => state.scene);
  const terrain = scene?.terrain;
  const footprints = scene ? buildingReceipt(scene) : null;
  const now = useNow(10_000);
  const weather = useWorldModel(() => readLiveWorldWeather(now));

  return (
    <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
      <p>Geometry © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className={`rounded-sm text-primary underline underline-offset-2 ${focus}`}>OpenStreetMap contributors · ODbL</a>{terrain?.source ? <> · terrain <a href={terrain.source.url} target="_blank" rel="noreferrer" className={`rounded-sm text-primary underline underline-offset-2 ${focus}`}>{terrain.source.name}</a></> : null}.</p>
      <details className="rounded-md border border-border px-2">
        <summary className={`list-item ${touchTarget} cursor-pointer py-3 font-medium text-foreground ${focus}`}>Weather and source details</summary>
        <div className="space-y-2 pb-2">
          <p>
            {weather ? <><span className="font-medium text-foreground">Weather</span> {weather.kind.replaceAll("-", " ")}{weather.temperatureC !== null && ` · ${weather.temperatureC.toFixed(0)} °C`}{weather.windSpeedMps !== null && ` · wind ${weather.windSpeedMps.toFixed(1)} m/s`}. {weather.source}, {moment(weather.observedAt)}, {weather.distanceM < 1000 ? `${Math.round(weather.distanceM)} m` : `${(weather.distanceM / 1000).toFixed(1)} km`} away. Sample changes game handling.</> : "Current weather unavailable. The vehicle uses base game handling."}
          </p>
          {scene && (
            <details className="rounded-md border border-border px-2">
              <summary className={`list-item ${touchTarget} cursor-pointer py-3 font-medium text-foreground ${focus}`}>Terrain, road and building sources</summary>
              <div className="space-y-2 pb-2">
                <p>Geometry © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className={`rounded-sm text-primary underline underline-offset-2 ${focus}`}>OpenStreetMap contributors · ODbL</a>. Roads read {moment(scene.fetchedAt)}. Widths come from contributor tags. Roads without widths use centerlines. Building heights from levels are estimates. Footprints with no height use outlines.</p>
                {footprints && <p>Building footprints · {footprints.provider} · read {moment(footprints.fetchedAt)}. {footprints.observedAt ? `OSM database date ${footprints.observedAt}.` : "Database date unavailable."}{scene.notes.includes(SCENE_BUILDINGS_CACHED_NOTE) && " Retained while the source refreshes."}</p>}
                {(scene.notes.includes(SCENE_BACKUP_NOTE) || scene.notes.includes(SCENE_BUILDINGS_BACKUP_NOTE)) && <p>The backup is served by <a href="https://ovp.dresel.systems/en/" target="_blank" rel="noreferrer" className={`rounded-sm text-primary underline underline-offset-2 ${focus}`}>Dresel Overpass</a> from daily OpenStreetMap extracts. Its <a href="https://ovp.dresel.systems/en/impressum.html" target="_blank" rel="noreferrer" className={`rounded-sm text-primary underline underline-offset-2 ${focus}`}>privacy notice</a> describes retention of query coordinates and server request metadata for 14 days.</p>}
                <p>Driving uses bare-earth surface roads. Bridge decks, tunnels and roads on other levels are omitted.</p>
                {terrain && <>
                  <p><a href={terrain.source.url} target="_blank" rel="noreferrer" className={`rounded-sm text-primary underline underline-offset-2 ${focus}`}>{terrain.source.name}</a>{terrain.fetchedAt !== null && ` · read ${moment(terrain.fetchedAt)}`}{terrain.status === "stale" && ` · last checked ${moment(terrain.checkedAt)}`}. {terrain.source.observedAt ? `Source date ${terrain.source.observedAt}.` : "Source acquisition dates unavailable."}</p>
                  {terrain.geoid && <p>USGS 3DEP bare-earth elevations use NAVD88. Elevations between grid samples are interpolated on terrain triangles. Placement approximates WGS84 ellipsoid height using NOAA <a href={terrain.geoid.sourceUrl} target="_blank" rel="noreferrer" className={`rounded-sm text-primary underline underline-offset-2 ${focus}`}>GEOID18</a> offsets interpolated from the four grid corners. Grid spacing describes the rendered samples. Survey accuracy and individual source resolution vary.</p>}
                  {terrain.notes.map((note, i) => <p key={i}>{note}</p>)}
                </>}
              </div>
            </details>
          )}
          {layers && (
            <details className="rounded-md border border-border px-2">
              <summary className={`list-item ${touchTarget} cursor-pointer py-3 font-medium text-foreground ${focus}`}>Layer receipts ({layers.length})</summary>
              <ul className="divide-y divide-border pb-1">
                {layers.map((layer) => (
                  <li key={layer.id} className="py-1.5">
                    <div className="flex flex-wrap justify-between gap-x-2"><span className="font-medium text-foreground">{layer.label}</span><span>{layer.status}{layer.count !== null && ` · ${layer.count}`}</span></div>
                    <p>{layer.source ?? layer.attribution}{layer.fetchedAt !== null && ` · read ${moment(layer.fetchedAt)}`}</p>
                    {layer.note && <p>{layer.note}</p>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </details>
    </div>
  );
}

const subscribeOrigin = () => () => {};
const browserSupportsNativeWorld = () => nativeWorldAvailable(window.location.origin);
const serverSupportsNativeWorld = () => false;

function NativeLinkControls({ hasFrame }: { hasFrame: boolean }) {
  const supported = useSyncExternalStore(subscribeOrigin, browserSupportsNativeWorld, serverSupportsNativeWorld);
  const stop = useRef<ReturnType<typeof connectNativeWorld> | null>(null);
  const [status, setStatus] = useState<NativeLinkStatus>({ phase: "idle", detail: "", lastAck: null });
  useEffect(() => () => stop.current?.(false), []);
  if (!supported) return null;
  const sharing = status.phase === "connecting" || status.phase === "connected";

  return (
    <div className="space-y-1">
      <button type="button" disabled={!hasFrame && !sharing} className={`w-full ${button}`} onClick={() => {
        if (sharing) {
          stop.current?.();
          stop.current = null;
        } else {
          stop.current = connectNativeWorld(setStatus);
        }
      }}>
        {sharing ? "Disconnect Breakwater" : "Connect to Breakwater"}
      </button>
      <p role="status" className="text-xs leading-snug text-muted-foreground">{status.detail}</p>
      {status.lastAck !== null && (
        <p className="text-xs tabular-nums text-muted-foreground">Shared with Breakwater · revision {status.lastAck}</p>
      )}
      <details className="rounded-md border border-border px-2 text-xs leading-relaxed text-muted-foreground">
        <summary className={`list-item ${touchTarget} cursor-pointer py-3 font-medium text-foreground ${focus}`}>Connection setup</summary>
        <ol className="list-decimal space-y-1 pb-2 pl-4">
          <li>Open <strong>Breakwater.exe</strong> from the extracted Windows app. It starts the connection and opens Arxiviq.</li>
          <li>Choose a place and enter Live world. No Python, PowerShell or provider keys are needed.</li>
          <li>Select Connect to Breakwater and leave the small connection window open while you play.</li>
        </ol>
      </details>
    </div>
  );
}

export default function LiveWorldPanel() {
  const open = useLiveWorldSession((state) => state.open);
  const scene = useLiveWorldSession((state) => state.scene);
  const region = useLiveWorldSession((state) => state.region);
  const request = useLiveWorldSession((state) => state.request);
  const message = useLiveWorldSession((state) => state.message);
  const graph = useLiveWorldSession((state) => state.graph);
  const paused = useLiveWorldSession((state) => state.paused);
  const following = useLiveWorldSession((state) => state.following);
  const roadLost = useLiveWorldSession((state) => state.roadLost);
  const blocked = useLiveWorldSession((state) => state.drive?.blocked === true);
  const turn = useLiveWorldSession((state) => state.drive?.turn ?? null);
  const setPaused = useLiveWorldSession((state) => state.setPaused);
  const setFollowing = useLiveWorldSession((state) => state.setFollowing);
  const queueTurn = useLiveWorldSession((state) => state.turn);
  const resetDrive = useLiveWorldSession((state) => state.resetDrive);
  const hasFrame = useWorldModel((state) => state.frame !== null);
  const [practiceFailed, setPracticeFailed] = useState(false);
  const limited = useMemo(() => graph?.limited || Boolean(scene && graph && pavementPlan(sceneRoads(scene, graph)).limited), [scene, graph]);
  if (!open) return null;

  const loading = request === "loading" || request === "refreshing";
  const driveDisabled = paused || roadLost;
  const ready = scene?.schema === "arxiviq.scene/2" && !!graph?.edges.size;
  const terrain = scene?.terrain;
  const roadCount = scene?.roads.length ?? 0;
  const explicitWidths = scene?.roads.filter((road) => road.widthM != null).length ?? 0;

  return (
    <FadeContent className="hud-panel pointer-events-auto min-w-0">
      <section aria-labelledby="live-world-title">
        <header className="flex items-start justify-between gap-2 border-b border-border px-3 py-2">
          <div className="min-w-0 space-y-0.5 pt-1">
            <h2 id="live-world-title" tabIndex={-1} className={`hud-display flex items-center gap-1.5 rounded-sm text-base font-semibold text-foreground ${focus}`}><CarFront aria-hidden="true" className="size-4 shrink-0 text-primary" /> Live world</h2>
            {region && <p className="tabular-nums text-xs text-muted-foreground">{formatLatLon(region.lat, region.lon)} · {region.radiusM / 1000} km radius</p>}
          </div>
          <button type="button" aria-label="Exit live world" onClick={closeLiveWorld} className={`grid size-[44px] ${touchTarget} shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground ${focus}`}><X aria-hidden="true" className="size-4" /></button>
        </header>

        <div className="space-y-3 px-3 py-2.5">
          <div role="status" className="text-xs leading-snug text-muted-foreground">
            {request === "loading" ? "Loading terrain, roads and buildings…" : message ? (scene ? `Retaining the last roads and buildings. ${message}` : message) : request === "refreshing" ? "Checking for updated terrain, roads and buildings…" : !scene ? "Waiting for the scene." : null}
            {scene && <>
              {terrain?.grid && terrain.status !== "ready" && <p>{terrain.status === "stale" ? "Retained terrain." : terrain.status === "partial" ? "Incomplete terrain." : "Measured terrain unavailable."}</p>}
              {!terrain?.grid && <p>Measured terrain unavailable.</p>}
              {scene.notes.includes(SCENE_BUILDINGS_UNAVAILABLE_NOTE) && <p>Building footprints unavailable.</p>}
              {scene.notes.includes(SCENE_BACKUP_NOTE) && <p>Roads from the backup map{scene.source.observedAt ? ` · OSM data ${scene.source.observedAt.slice(0, 10)}` : ""}.</p>}
              {scene.notes.includes(SCENE_BUILDINGS_BACKUP_NOTE) && <p>Footprints from the backup map.</p>}
              {scene.notes.includes(SCENE_BUILDINGS_CACHED_NOTE) && <p>Retained building footprints · source dates below.</p>}
              {scene.notes.includes(SCENE_CACHED_NOTE) && <p>Retained roads · read {moment(scene.fetchedAt)}.</p>}
              {limited && <p>Some road geometry was omitted in this dense scene.</p>}
              {!ready && <p>No road segments with usable terrain in this area.</p>}
            </>}
          </div>
          {roadLost && <p role="status" className="text-xs text-foreground">Drive paused because the current road or its elevation is unavailable. {ready ? "Reset the car to a mapped road to continue." : "Refresh the scene or use another view."}</p>}

          {ready && (
            <div className="space-y-2">
              <Meter />
              <div className="grid grid-cols-3 gap-1.5">
                <button type="button" aria-pressed={turn === "left"} disabled={driveDisabled} onClick={() => queueTurn("left")} className={button}><ArrowLeft aria-hidden="true" className="size-4" /> Left</button>
                <HoldButton control="throttle" label="Accelerate" icon={ArrowUp} disabled={driveDisabled} />
                <button type="button" aria-pressed={turn === "right"} disabled={driveDisabled} onClick={() => queueTurn("right")} className={button}><ArrowRight aria-hidden="true" className="size-4" /> Right</button>
                <HoldButton control="reverse" label="Reverse" icon={ArrowDown} disabled={driveDisabled} />
                <HoldButton control="brake" label="Brake" icon={CircleStop} disabled={driveDisabled} />
                <button type="button" disabled={roadLost} onClick={() => setPaused(!paused)} className={button}>{paused ? <Play aria-hidden="true" className="size-4" /> : <Pause aria-hidden="true" className="size-4" />}{paused ? "Resume" : "Pause"}</button>
              </div>
              {blocked && !roadLost && <p className="text-xs text-muted-foreground">End of this route. Reverse where the road allows it or reset the car.</p>}
              <p className="text-xs leading-relaxed text-muted-foreground">Hold WASD or arrow keys to drive. Space brakes. P or Escape pauses. Follow the mapped roads in a simulated car.</p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button type="button" disabled={!ready} aria-pressed={following} onClick={() => setFollowing(!following)} className={button}><LocateFixed aria-hidden="true" className="size-4" /> Follow car</button>
            <button type="button" disabled={!hasFrame} onClick={frameLiveWorld} className={button}><Map aria-hidden="true" className="size-4" /> Frame area</button>
            {ready ? <button type="button" onClick={resetDrive} className={button}><RotateCcw aria-hidden="true" className="size-4" /> Reset car</button> : <button type="button" onClick={startLiveWorld} className={button}>Use this view</button>}
            <button type="button" disabled={loading || !hasFrame} onClick={() => { void refreshLiveWorld(); }} className={button}><RefreshCw aria-hidden="true" className="size-4" />{scene ? "Refresh scene" : "Retry"}</button>
          </div>

          {ready && (
            <div className="space-y-1.5">
              <button type="button" className={`w-full ${button}`} onClick={() => {
                // Practice is a static public page, not a Next route: full same-tab navigation keeps sessionStorage.
                // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                if (stashPracticeScene(scene)) window.location.assign(PRACTICE_SCENE_URL);
                else setPracticeFailed(true);
              }}>
                <Gamepad2 aria-hidden="true" className="size-4" /> Plan or play this region
              </button>
              {practiceFailed && (
                <div role="alert" className="space-y-1.5 text-xs leading-snug text-muted-foreground">
                  <p>This browser could not hold the scene for the practice page. Export the snapshot instead, or open the default course.</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button type="button" disabled={!hasFrame} onClick={downloadLiveWorld} className={button}><Download aria-hidden="true" className="size-4" /> Snapshot (JSON)</button>
                    <a href="/practice/index.html" className={button}><Gamepad2 aria-hidden="true" className="size-4" /> Default course</a>
                  </div>
                </div>
              )}
            </div>
          )}

          <details className="rounded-md border border-border px-2 text-xs leading-relaxed text-muted-foreground">
            <summary className={`list-item ${touchTarget} cursor-pointer py-3 font-medium text-foreground ${focus}`}>Scene details and export</summary>
            <div className="space-y-2 pb-2">
              {scene && <p>{terrain?.grid ? `USGS 3DEP · ${gridSpacing(terrain.grid)}` : "Measured terrain unavailable."} {explicitWidths.toLocaleString()} of {roadCount.toLocaleString()} OSM roads have widths · {scene.buildings.length.toLocaleString()} building footprints.</p>}
              <button type="button" disabled={!hasFrame} onClick={downloadLiveWorld} className={`w-full ${button}`}><Download aria-hidden="true" className="size-4" /> World snapshot (JSON)</button>
            </div>
          </details>
          <Sources />
          <NativeLinkControls hasFrame={hasFrame} />
        </div>
      </section>
    </FadeContent>
  );
}
