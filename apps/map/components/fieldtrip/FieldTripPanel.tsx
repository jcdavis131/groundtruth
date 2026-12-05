"use client";

import { ArrowRight, Check, Compass, ScanSearch, X } from "lucide-react";
import { advanceFieldTrip, closeFieldTrip, focusFieldStop, showFieldStopOnMap, startFieldTrip } from "@/lib/fieldtrip/actions";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { formatLatLon } from "@/lib/globe/geo";

const focusStyle = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const actionStyle = `inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium ${focusStyle}`;
const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function RecordDate({ timestamp }: { timestamp: number | null }) {
  if (timestamp === null) return "Unknown";
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "Unknown";
  const iso = date.toISOString();
  return <time dateTime={iso} title={`${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`}>{dateFormat.format(date)}</time>;
}

export default function FieldTripPanel() {
  const { open, stops, index, visited } = useFieldTrip();
  if (!open) return null;

  const total = stops.length;
  const complete = total > 0 && visited.length === total;
  const current = complete ? undefined : stops[index];
  const lastStop = index === total - 1;

  function primaryAction() {
    if (current) advanceFieldTrip();
    else startFieldTrip();
  }

  return (
    <section aria-label="Field trip" className="hud-panel pointer-events-auto min-w-0">
      <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-1">
        <h2 id="field-trip-title" tabIndex={-1} className="hud-display flex items-center gap-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-primary">
          <Compass aria-hidden="true" className="size-4 shrink-0 text-tone-cyan" />
          Field trip
        </h2>
        <button
          type="button"
          aria-label="Close field trip"
          onClick={closeFieldTrip}
          className={`flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground ${focusStyle}`}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </header>

      <div className="space-y-3 px-3 py-3">
        {total > 0 && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap justify-between gap-x-2 gap-y-1 text-xs">
              <span className="font-medium text-foreground" role="status">
                {complete ? "Field trip complete" : `Stop ${index + 1} of ${total}`}
              </span>
              <span className="tabular-nums text-muted-foreground">{visited.length} of {total} explored</span>
            </div>
            <div
              role="progressbar"
              aria-label="Stops explored"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={visited.length}
              aria-valuetext={`${visited.length} of ${total} stops explored`}
              className="flex gap-1"
            >
              {stops.map((stop) => (
                <span key={stop.key} className={`h-1 flex-1 rounded-full ${visited.includes(stop.key) ? "bg-tone-cyan" : "bg-border"}`} />
              ))}
            </div>
          </div>
        )}

        {current && (
          <div className="space-y-2 rounded-md border border-border bg-accent/30 px-2.5 py-2">
            <h3 className="hud-display text-[15px] leading-snug break-words text-foreground">{current.name}</h3>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs leading-snug">
              <dt className="text-muted-foreground">Source</dt>
              <dd className="break-words text-foreground">{current.source}</dd>
              <dt className="text-muted-foreground">Observed</dt>
              <dd className="tabular-nums text-foreground"><RecordDate timestamp={current.observedAt} /></dd>
              <dt className="text-muted-foreground">Map retrieved</dt>
              <dd className="tabular-nums text-foreground"><RecordDate timestamp={current.fetchedAt} /></dd>
              <dt className="text-muted-foreground">Coordinates</dt>
              <dd className="tabular-nums text-foreground">{formatLatLon(current.lat, current.lon)}</dd>
            </dl>
          </div>
        )}

        {total === 0 && (
          <div role="status" className="space-y-1 text-xs leading-relaxed">
            <p className="font-medium text-foreground">No eligible records are loaded within 50 km.</p>
            <p className="text-muted-foreground">Turn on Surface water or Dams, move closer to a place, and rebuild.</p>
          </div>
        )}

        {total > 0 && (
          <ol aria-label="Field trip stops" className="space-y-1 rounded-md border border-border px-2 py-1.5">
            {stops.map((stop, position) => {
              const explored = visited.includes(stop.key);
              const active = stop.key === current?.key;
              return (
                <li
                  key={stop.key}
                  aria-current={active ? "step" : undefined}
                  className={`flex min-w-0 items-center gap-2 rounded px-1 py-0.5 text-xs ${active ? "bg-accent font-medium text-foreground" : "text-muted-foreground"}`}
                >
                  <span aria-hidden="true" className={`grid size-5 shrink-0 place-items-center rounded-full border tabular-nums ${active || explored ? "border-tone-cyan/40 text-tone-cyan" : "border-border"}`}>
                    {position + 1}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{stop.name}</span>
                  {explored && <Check aria-label="Explored" className="size-3.5 shrink-0 text-tone-cyan" />}
                </li>
              );
            })}
          </ol>
        )}

        <div className="grid gap-1.5">
          <button type="button" onClick={primaryAction} className={`${actionStyle} bg-primary text-primary-foreground hover:bg-primary/90`}>
            {current ? (lastStop ? "Finish field trip" : "Mark explored & next") : complete ? "New trip from this view" : "Rebuild from current view"}
            <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
          </button>
          {current && (
            <button type="button" onClick={showFieldStopOnMap} className={`${actionStyle} border border-border text-foreground hover:bg-accent`}>
              <Compass aria-hidden="true" className="size-4 shrink-0" />
              Show stop on map
            </button>
          )}
          {current && (
            <button type="button" onClick={focusFieldStop} className={`${actionStyle} border border-border text-foreground hover:bg-accent`}>
              <ScanSearch aria-hidden="true" className="size-4 shrink-0" />
              Inspect record
            </button>
          )}
        </div>
        {current && <p className="text-[11px] leading-snug text-muted-foreground">Map retrieved is when this layer was fetched, not the age of the source record.</p>}
        <p className="text-[11px] leading-snug text-muted-foreground">Straight-line map exploration. Use a road map for travel.</p>
      </div>
    </section>
  );
}
