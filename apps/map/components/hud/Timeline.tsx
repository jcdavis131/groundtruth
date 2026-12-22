"use client";
// One clock surface for live time, short replays and historical playback.

import { ChevronDown, ChevronUp, Pause, Play, Radio } from "lucide-react";
import { useState } from "react";
import { useGlobe } from "@/lib/store/globe";
import { goLive, isLive, setAnimate, setMissionTime, setMultiplier } from "@/lib/globe/clock";
import FadeContent from "@/components/react-bits/FadeContent";
import { fmtUtc } from "./TopBar";
import { useNow } from "@/lib/hooks/useNow";
import TimeScrubber from "./TimeScrubber";

const RANGE_MS = 24 * 3600 * 1000;
const RATES = [1, 10, 60, 600, 3600];

export default function Timeline({ compact = false }: { compact?: boolean } = {}) {
  const [expanded, setExpanded] = useState(false);
  const clock = useGlobe((s) => s.clock);
  const now = useNow(1000);
  const live = isLive(clock.offsetMs);
  const pct = ((clock.offsetMs + RANGE_MS) / (2 * RANGE_MS)) * 100;
  const mission = now ? now + clock.offsetMs : 0;

  return (
    <div data-hud-occluder className={compact ? "map-timeline pointer-events-auto w-full" : "map-timeline pointer-events-auto absolute bottom-3 left-1/2 z-30 w-[440px] max-w-[calc(100vw-24px)] -translate-x-1/2"}>
      <div className="hud-panel px-2 py-1">
        <div className="flex min-h-10 items-center gap-1">
          <button type="button" onClick={() => goLive()} aria-pressed={live} className="hud-btn !px-2" title="Return to live time">
            <span className={live ? "mpc-led" : "mpc-led"} data-tone={live ? undefined : "amber"} aria-hidden />
            <Radio className="size-3.5" /> Live
          </button>
          {!clock.timeMachine && <button type="button" onClick={() => setAnimate(!clock.animate)} className="hud-btn" aria-label={clock.animate ? "Pause clock" : "Run clock"}>
            {clock.animate ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>}
          <span className="mpc-lcd ml-auto" data-state={live || clock.timeMachine ? undefined : "off"} aria-label={clock.timeMachine ? "Historical playback" : `Mission time ${fmtUtc(mission).slice(11)} UTC${live ? ", live" : ""}`}>
            {clock.timeMachine ? "HIST" : fmtUtc(mission).slice(11)}
            {!live && !clock.timeMachine && <span className="ml-2">{clock.offsetMs > 0 ? "+" : "−"}{fmtOffset(Math.abs(clock.offsetMs))}</span>}
          </span>
          <button type="button" onClick={() => setExpanded((v) => !v)} className="hud-btn ml-1" aria-expanded={expanded} aria-controls="map-time-controls" aria-label={expanded ? "Hide time controls" : "Show time controls"}>
            <span>Time</span>
            {expanded ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
          </button>
        </div>
        {/* Keep playback mounted while folded so its chosen speed is preserved. */}
        <div id="map-time-controls" hidden={!expanded} className="map-time-controls border-t border-border px-2 pb-2 pt-3">
          {!clock.timeMachine && <FadeContent>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">{fmtUtc(mission).slice(0, 10)} · UTC</span>
              <div className="flex items-center gap-1" aria-label="Clock speed">
                {RATES.map((rate) => (
                  <button key={rate} type="button" onClick={() => setMultiplier(rate)} aria-pressed={clock.multiplier === rate} className={`min-h-8 rounded-md px-2 text-[11px] tabular-nums ${clock.multiplier === rate ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent"}`}>{rate}×</button>
                ))}
              </div>
            </div>
            <div className="relative mx-2 mb-4 mt-4 h-8">
              <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-border" />
              {[-24, -12, 0, 12, 24].map((hour) => (
                <div key={hour} className="pointer-events-none absolute top-0 flex -translate-x-1/2 flex-col items-center" style={{ left: `${((hour + 24) / 48) * 100}%` }}>
                  <div className={`h-2 w-px ${hour === 0 ? "bg-foreground/60" : "bg-border"}`} />
                  <div className="mt-4 text-[9px] tabular-nums text-muted-foreground">{hour === 0 ? "NOW" : `${hour > 0 ? "+" : ""}${hour}h`}</div>
                </div>
              ))}
              <input type="range" min={-RANGE_MS} max={RANGE_MS} step={60_000} value={Math.max(-RANGE_MS, Math.min(RANGE_MS, clock.offsetMs))} onChange={(event) => setMissionTime(Date.now() + Number(event.target.value))} className="timeline-range absolute inset-x-0 top-1/2 h-4 w-full -translate-y-1/2 cursor-ew-resize appearance-none bg-transparent" aria-label="Mission time offset" />
              <div className="pointer-events-none absolute top-1/2 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 bg-warn" style={{ left: `${Math.max(0, Math.min(100, pct))}%`, opacity: live ? 0 : 1 }} />
            </div>
          </FadeContent>}
          <TimeScrubber />
        </div>
      </div>
    </div>
  );
}

function fmtOffset(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
  return `${seconds}s`;
}
