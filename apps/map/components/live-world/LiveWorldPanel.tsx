"use client";

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CarFront, CircleStop, Download, LocateFixed, Map, Pause, Play, RefreshCw, RotateCcw, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import FadeContent from "@/components/react-bits/FadeContent";
import { formatLatLon } from "@/lib/globe/geo";
import { useNow } from "@/lib/hooks/useNow";
import { closeLiveWorld, downloadLiveWorld, frameLiveWorld, refreshLiveWorld, startLiveWorld } from "@/lib/liveWorld/actions";
import { connectNativeWorld, nativeWorldAvailable, type NativeLinkStatus } from "@/lib/liveWorld/nativeLink";
import { useLiveWorldSession, type DriveControl } from "@/lib/liveWorld/session";
import { readLiveWorldWeather, useWorldModel } from "@/lib/liveWorld/store";

const focus = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
// The shared mobile sheet sets an unlayered 32 px minimum on its buttons.
const touchTarget = "min-h-[44px]! min-w-[44px]!";
const button = `inline-flex ${touchTarget} items-center justify-center gap-1.5 rounded-md border border-border px-2 text-xs font-medium text-foreground hover:bg-accent aria-pressed:border-primary aria-pressed:text-primary disabled:opacity-50 ${focus}`;
const clock = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hourCycle: "h23" });

function moment(timestamp: number) { return `${clock.format(timestamp)} UTC`; }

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
  const now = useNow(10_000);
  const weather = useWorldModel(() => readLiveWorldWeather(now));

  return (
    <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
      <p>
        {weather ? <><span className="font-medium text-foreground">Weather</span> {weather.kind.replaceAll("-", " ")}{weather.temperatureC !== null && ` · ${weather.temperatureC.toFixed(0)} °C`}{weather.windSpeedMps !== null && ` · wind ${weather.windSpeedMps.toFixed(1)} m/s`}. {weather.source}, {moment(weather.observedAt)}, {weather.distanceM < 1000 ? `${Math.round(weather.distanceM)} m` : `${(weather.distanceM / 1000).toFixed(1)} km`} away. Sample changes game handling.</> : "Current weather unavailable. The vehicle uses base game handling."}
      </p>
      {scene && (
        <p>
          Roads and footprints © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className={`rounded-sm text-primary underline underline-offset-2 ${focus}`}>OpenStreetMap contributors · ODbL</a>. Read {moment(scene.fetchedAt)}. Heights from levels are estimates. Blue-gray blocks use an illustrative height where no height is available.
        </p>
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
        <p className="text-xs tabular-nums text-muted-foreground">Last saved by the local receiver · revision {status.lastAck}</p>
      )}
      <details className="rounded-md border border-border px-2 text-xs leading-relaxed text-muted-foreground">
        <summary className={`list-item ${touchTarget} cursor-pointer py-3 font-medium text-foreground ${focus}`}>Connection setup</summary>
        <ol className="list-decimal space-y-1 pb-2 pl-4">
          <li>From the Breakwater checkout, run <code>python tools/live_world/bridge.py</code>. If this map is at <code>http://localhost:4183</code>, add <code>--dev</code>.</li>
          <li>Run <code>breakwater --live-world &quot;&lt;frame path&gt;&quot;</code> using the <code>frame.json</code> path printed by the companion.</li>
          <li>Choose Connect to Breakwater and leave the receiver window open while you play.</li>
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
  const ready = useLiveWorldSession((state) => !!state.graph?.edges.size);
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
  if (!open) return null;

  const loading = request === "loading" || request === "refreshing";
  const driveDisabled = paused || roadLost;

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
            {request === "loading" ? "Loading roads and buildings…" : message ? (scene ? `Showing the last scene. ${message}` : message) : scene && !ready ? "No connected road segments were returned for this area." : request === "refreshing" ? "Checking for newer roads and buildings…" : !scene ? "Waiting for the scene." : `${scene.roads.length.toLocaleString()} source roads · ${scene.buildings.length.toLocaleString()} building outlines${scene.complete ? "" : " · partial coverage"}`}
          </div>
          {roadLost && <p role="status" className="text-xs text-foreground">The road under the car changed. {ready ? "Reset the car to a mapped road to continue." : "Use another view to continue."}</p>}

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

          <Sources />
          <NativeLinkControls hasFrame={hasFrame} />
          <button type="button" disabled={!hasFrame} onClick={downloadLiveWorld} className={`w-full ${button}`}><Download aria-hidden="true" className="size-4" /> World snapshot (JSON)</button>
        </div>
      </section>
    </FadeContent>
  );
}
