"use client";

import FadeContent from "@/components/react-bits/FadeContent";
import { timeAgo } from "@/lib/globe/geo";
import { LAYERS } from "@/lib/layers";
import { erroringLayers, groupLayers, searchLayers } from "@/lib/layers/groups";
import type { LayerDefinition, LayerId } from "@/lib/layers/types";
import { useMobile } from "@/lib/mobile/store";
import { PERSONA_BY_ID } from "@/lib/personas/registry";
import { useLens } from "@/lib/personas/store";
import { useGlobe, type LayerStatus } from "@/lib/store/globe";
import { ChevronDown, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import FieldControls from "./FieldControls";
import LayerOptions, { OPTION_LAYERS } from "./LayerOptions";
import TileControls, { PICTURE_LAYERS } from "./TileControls";

function LayerRow({
  layer,
  on,
  status,
  setLayer,
}: {
  layer: LayerDefinition;
  on: boolean;
  status: LayerStatus | undefined;
  setLayer: (id: LayerId, on: boolean) => void;
}) {
  const source = (on && status?.source) || layer.attribution;
  const statusText = !on
    ? null
    : status?.error
      ? "Error"
      : !status?.fetchedAt || status.loading
        ? "Loading…"
        : status.picture
          ? "Map"
          : status.count.toLocaleString();
  const detailId = `layer-detail-${layer.id}`;

  return (
    <li className="rounded-lg border border-border/60">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-describedby={detailId}
        aria-label={layer.label}
        onClick={() => setLayer(layer.id, !on)}
        title={layer.description}
        className="flex min-h-11! w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-muted/50"
      >
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: layer.color }} aria-hidden />
        <span className="hud-display min-w-0 flex-1 text-[13px] leading-tight text-foreground">{layer.label}</span>
        {statusText && (
          <span
            className={`shrink-0 text-[11px] tabular-nums ${status?.error ? "text-alert" : "text-muted-foreground"}`}
            aria-hidden
          >
            {statusText}
          </span>
        )}
        <span
          aria-hidden
          className={`flex h-4 w-7 shrink-0 items-center rounded-full border px-0.5 ${on ? "justify-end border-primary bg-primary text-primary-foreground" : "justify-start border-border bg-muted text-muted-foreground"}`}
        >
          <span className="size-2.5 rounded-full bg-current" />
        </span>
      </button>
      <div id={detailId} className="space-y-1 px-2.5 pb-2 pl-7 text-[11px] leading-snug text-muted-foreground">
        {statusText && (
          <span className="sr-only">
            {status?.fetchedAt && !status.loading && !status.error && !status.picture ? `${statusText} records` : statusText}.
          </span>
        )}
        {(layer.simulated || layer.estimate) && (
          <div className="flex flex-wrap gap-1.5">
            {layer.simulated && <span className="rounded border border-warn/40 px-1 text-[10px] text-warn">SIMULATED</span>}
            {layer.estimate && (
              <span className="rounded border border-warn/40 px-1 text-[10px] text-warn" title={layer.estimate}>ESTIMATE</span>
            )}
          </div>
        )}
        <p className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 break-words">{source}</span>
          {on && !!status?.fetchedAt && (
            <span className="shrink-0 tabular-nums">{timeAgo(status.fetchedAt)}</span>
          )}
        </p>
        {on && status?.error && <p className="break-words text-alert">{status.error}</p>}
        {on && status?.note && status.note !== source && <p className="break-words">{status.note}</p>}
      </div>
      {on && layer.id === "field" && <div className="pr-2.5 pb-2.5"><FieldControls /></div>}
      {on && PICTURE_LAYERS.has(layer.id) && <div className="pr-2.5 pb-2.5"><TileControls id={layer.id} /></div>}
      {on && OPTION_LAYERS.has(layer.id) && <div className="pr-2.5 pb-2.5"><LayerOptions id={layer.id} /></div>}
    </li>
  );
}

function LayerBrowser({ embedded, lens }: { embedded: boolean; lens?: readonly LayerId[] }) {
  const layers = useGlobe((s) => s.layers);
  const status = useGlobe((s) => s.status);
  const setLayer = useGlobe((s) => s.setLayer);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  // Capture the groups when this lens opens. Toggling a row keeps it in place.
  const [groups] = useState(() => groupLayers(LAYERS, { lens, on: layers }));
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(timer);
  }, []);

  const searching = query.trim().length > 0;
  const matches = searching ? searchLayers([...groups.primary, ...groups.more], query) : [];
  const hiddenErrors = searching || showAll ? [] : erroringLayers(groups.more, layers, status);
  const activeCount = LAYERS.filter((layer) => layers[layer.id]).length;

  function rows(items: LayerDefinition[]) {
    return (
      <ul className="space-y-1.5">
        {items.map((layer) => (
          <LayerRow
            key={layer.id}
            layer={layer}
            on={layers[layer.id]}
            status={status[layer.id]}
            setLayer={setLayer}
          />
        ))}
      </ul>
    );
  }

  function closeLayers() {
    useMobile.getState().setLayersOpen(false);
    document.getElementById("map-layers-trigger")?.focus();
  }

  return (
    <>
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
        <h2 className="hud-display min-w-0 flex-1 text-base text-foreground">Layers</h2>
        <span className="text-[11px] text-muted-foreground tabular-nums">{activeCount} of {LAYERS.length} on</span>
        {!embedded && (
          <button
            type="button"
            onClick={closeLayers}
            aria-label="Close layers"
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </header>
      <label className="mx-3 my-2.5 flex shrink-0 items-center gap-2 rounded-md border border-border bg-background/50 px-2.5 focus-within:border-ring">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="sr-only">Search layers</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search layers"
          className="min-h-10 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none"
        />
      </label>
      <div className={`${embedded ? "" : "min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:thin]"} space-y-2.5 px-3 pb-3`}>
        {searching ? (
          <>
            <p role="status" className="text-[11px] text-muted-foreground">
              {matches.length === 0 ? "No layers match your search." : `${matches.length} ${matches.length === 1 ? "layer" : "layers"} found`}
            </p>
            {matches.length > 0 && rows(matches)}
          </>
        ) : (
          <>
            <h3 className="text-[11px] font-medium text-muted-foreground">Quick access</h3>
            {rows(groups.primary)}
            {groups.more.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setShowAll((open) => !open)}
                  aria-expanded={showAll}
                  aria-controls="hud-layers-catalogue"
                  className="flex min-h-11! w-full items-center justify-between gap-2 rounded-md border border-border px-2.5 text-left text-[12px] text-foreground hover:bg-muted/50"
                >
                  <span>More layers ({groups.more.length})</span>
                  <ChevronDown className={`size-4 shrink-0 ${showAll ? "rotate-180" : ""}`} aria-hidden />
                </button>
                <div id="hud-layers-catalogue" hidden={!showAll}>
                  {showAll && rows(groups.more)}
                </div>
              </>
            )}
            {hiddenErrors.length > 0 && (
              <ul className="space-y-1 text-[11px] text-alert" aria-label="Other layers with loading errors">
                {hiddenErrors.slice(0, 3).map(({ layer, error }) => (
                  <li key={layer.id} className="break-words">{layer.label}: {error}</li>
                ))}
                {hiddenErrors.length > 3 && <li>+{hiddenErrors.length - 3} more layers with errors</li>}
              </ul>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** The desktop panel and phone sheet share the same catalogue and controls. */
export default function LayerPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const personaId = useLens((s) => s.personaId);
  const lens = personaId ? PERSONA_BY_ID[personaId].layers : undefined;

  return (
    <aside
      data-hud-occluder={embedded ? undefined : true}
      id="hud-layers"
      tabIndex={-1}
      aria-label="Layers"
      className={embedded
        ? "pointer-events-auto w-full"
        : "pointer-events-auto absolute left-3 top-[76px] z-30 flex max-h-[calc(100dvh-140px)] w-[var(--col-w)] max-w-[calc(100vw-24px)] flex-col"}
    >
      <FadeContent className={embedded ? "hud-panel rounded-xl" : "hud-panel flex min-h-0 flex-col overflow-hidden rounded-xl"}>
        <LayerBrowser key={personaId ?? "default"} embedded={embedded} lens={lens} />
      </FadeContent>
    </aside>
  );
}
