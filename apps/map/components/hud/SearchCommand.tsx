"use client";
// ⌘K palette: find a flight / ship / satellite / camera by callsign, name or
// id among loaded objects, geocode a place, find a Public Land Survey System
// township or section by its description ("T12N R3W S33"), or run a cockpit
// command. The PLSS lookup reads survey numbers only (lib/infra/plss.ts).
//
// Places are asked for only on Enter or a click, never while typing: they come
// from OpenStreetMap Nominatim, whose usage policy forbids auto-complete
// (https://operations.osmfoundation.org/policies/nominatim/).
//
// By meaning (embeddings round 1): a "Collections" group ranks the catalogue
// cards for the query through /api/catalog?op=search (the server embeds the
// query; no weights in the browser for it), and, behind ?semantic=1, a "By
// meaning" group ranks loaded records by their record text (never names or
// ids): the gated hybrid (lib/embed/gatedHybrid.ts), BM25 and potion-base-8M
// cosine fused, shown only when the frozen gate (lib/embed/gateConfig.ts)
// says something relevant is loaded. The model loads on first use.
// Letter-by-letter matches always come first and are never repeated below.

import { useEffect, useMemo, useState } from "react";
import { ArrowDownToDot, Grid3x3, Library, MapPin, MessageCircleQuestionMark, Radar, Sparkles, Terminal } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useGlobe } from "@/lib/store/globe";
import { allFeatures } from "@/lib/globe/registry";
import { flyTo, flyToSelection, homeView } from "@/lib/globe/camera";
import { goLive } from "@/lib/globe/clock";
import { LAYERS, LAYER_BY_ID } from "@/lib/layers";
import type { LayerFeature } from "@/lib/layers/types";
import { matchScore } from "@/lib/search/allowlist";
import { isArea, shortName, townOf } from "@/lib/search/town";
import { parseTrs, type PlssCandidate } from "@/lib/infra/plss";
import { openHere } from "@/lib/whatshere/here";
import { queryText } from "@/lib/catalog/recordText";
import { potionBrowser } from "@/lib/embed/loadBrowser";
import { RecordIndex, featureKey, type RecordHit } from "@/lib/embed/recordIndex";
// The gate for the By meaning group, frozen on dev data before blind set C (writeups/panel-2026-10-18b/gate/PREREG.md).
// The group stays flagged (semanticRecordsOn) until a blind query set passes.
import { GATE_CONFIG } from "@/lib/embed/gateConfig";
import { trackRecordOpen, trackResultOpen, trackSearch } from "@/lib/analytics/events";
import { askJevAboutPick } from "@/lib/jev/store";
import { JEV_PLACE_TYPES } from "@/lib/jev/ask";
import { dropInAt, startDropIn } from "@/lib/dropin/door";
import { useJevOn } from "./AskJevOverlay";

/** A catalogue card ranked by meaning (/api/catalog?op=search). */
export interface CardSearchHit {
  id: string;
  title: string;
  layer: string;
  score: number;
}

export async function catalogSearch(q: string, signal?: AbortSignal, limit = 3): Promise<CardSearchHit[]> {
  const res = await fetch(`/api/catalog?op=search&q=${encodeURIComponent(q)}&limit=${limit}`, { signal });
  if (!res.ok) return [];
  const json = (await res.json()) as { data?: { hits?: CardSearchHit[] } };
  return json.data?.hits ?? [];
}

/** The "By meaning" record group is on only with ?semantic=1 until a hand-written eval sets its threshold. */
export function semanticRecordsOn(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("semantic") === "1";
  } catch {
    return false;
  }
}

/** Rows shown in the By meaning and Collections groups. */
const RECORD_ROWS = 8;
const CARD_ROWS = 3;

let recordIndex: RecordIndex | null = null;

/**
 * Loaded records for a query by the gated hybrid (one row per distinct record text, score = cosine),
 * skipping those already matched by letters. Loads the embedder on first use.
 */
export async function searchRecordsByMeaning(q: string, exclude: ReadonlySet<string>): Promise<RecordHit[]> {
  const text = queryText(q);
  if (!text) return [];
  const model = await potionBrowser();
  recordIndex ??= new RecordIndex(model);
  recordIndex.sync(allFeatures());
  const v = model.embed(text);
  return v ? recordIndex.searchGated(text, v, GATE_CONFIG, RECORD_ROWS, exclude) : [];
}

export interface GeocodeHit {
  name: string;
  lat: number;
  lon: number;
  type: string;
  bbox?: [number, number, number, number];
}

/** Shortest text the palette offers to look up as a place. */
const MIN_PLACE = 3;

/** Asks OpenStreetMap Nominatim through /api/geocode. Call it on an explicit action only, never as someone types. */
export async function geocode(q: string, signal?: AbortSignal): Promise<GeocodeHit[]> {
  const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, { signal });
  if (!res.ok) return [];
  const json = (await res.json()) as { data: GeocodeHit[] };
  return json.data ?? [];
}

/** The townships or sections a T-R-S description names (BLM CadNSDI via /api/infra); empty for anything else. */
export async function plssSearch(q: string, signal?: AbortSignal): Promise<PlssCandidate[]> {
  if (!parseTrs(q)) return [];
  const res = await fetch(`/api/infra?op=plss-search&q=${encodeURIComponent(q)}`, { signal });
  if (!res.ok) return [];
  const json = (await res.json()) as { data?: PlssCandidate[] };
  return json.data ?? [];
}

/** Camera height that frames a PLSS box (a section is a mile; a township six). */
export function heightForPlss(c: Pick<PlssCandidate, "bbox" | "lat">): number {
  const [w, s, e, n] = c.bbox;
  const span = Math.max((e - w) * Math.cos((c.lat * Math.PI) / 180), n - s) * 111_000;
  return Math.min(60_000, Math.max(4_000, span * 2.2));
}

function searchFeatures(q: string, limit = 12): LayerFeature[] {
  const needle = q.trim().toLowerCase();
  if (needle.length < 2) return [];
  const hits: Array<[number, LayerFeature]> = [];
  for (const f of allFeatures()) {
    // Names, ids and allowlisted identifier and place fields only (lib/search/allowlist.ts).
    const score = matchScore(f.properties, needle);
    if (score > 0) hits.push([score, f]);
  }
  hits.sort((a, b) => b[0] - a[0] || a[1].properties.name.localeCompare(b[1].properties.name));
  return hits.slice(0, limit).map(([, f]) => f);
}

export default function SearchCommand() {
  const open = useGlobe((s) => s.searchOpen);
  const setOpen = useGlobe((s) => s.setSearchOpen);
  const setLayer = useGlobe((s) => s.setLayer);
  const seed = useGlobe((s) => s.searchSeed);
  const seedAsks = useGlobe((s) => s.searchAsks);
  const jev = useJevOn();
  const [q, setQ] = useState("");
  // What was typed in the home page's search field carries into the palette
  // once per opening (adjusted during render, not in an effect).
  const [seeded, setSeeded] = useState(false);
  // The text a place request is out for; "" when none is.
  const [asking, setAsking] = useState("");
  if (open && seed && !seeded) {
    setSeeded(true);
    setQ(seed);
    if (seedAsks && seed.length >= MIN_PLACE) setAsking(seed);
  } else if (!open && seeded) {
    setSeeded(false);
  }
  const [placeHits, setPlaceHits] = useState<{ q: string; hits: GeocodeHit[] }>({ q: "", hits: [] });
  const [plssHits, setPlssHits] = useState<{ q: string; hits: PlssCandidate[] }>({ q: "", hits: [] });
  const [cardHits, setCardHits] = useState<{ q: string; hits: CardSearchHit[] }>({ q: "", hits: [] });
  const [meaningHits, setMeaningHits] = useState<{ q: string; hits: RecordHit[] }>({ q: "", hits: [] });

  const objects = useMemo(() => searchFeatures(q), [q]);
  // Only show geocode results that belong to the current query.
  const term = q.trim();
  const answered = placeHits.q === term;
  const places = answered ? placeHits.hits : [];
  // The town that was asked for: its street is one step away, above everything else that has the letters in it.
  // (The setting is written out, here and below, so that a build without the city page has none of it: lib/dropin/setting.ts.)
  const town = process.env.BREAKWATER_DROP_IN === "city" ? townOf(places) : null;
  const sections = plssHits.q === q.trim() ? plssHits.hits : [];
  const cards = cardHits.q === q.trim() ? cardHits.hits : [];
  const meaning = meaningHits.q === q.trim() ? meaningHits.hits : [];

  useEffect(() => {
    const term = q.trim();
    if (term.length < 3) return;
    const ctrl = new AbortController();
    const id = setTimeout(() => {
      catalogSearch(term, ctrl.signal, CARD_ROWS)
        .then((hits) => setCardHits({ q: term, hits }))
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(id);
      ctrl.abort();
    };
  }, [q]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 3 || !semanticRecordsOn()) return;
    let live = true;
    const exclude = new Set(objects.map(featureKey));
    const id = setTimeout(() => {
      searchRecordsByMeaning(term, exclude)
        .then((hits) => live && setMeaningHits({ q: term, hits }))
        .catch(() => {});
    }, 350);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, objects]);

  useEffect(() => {
    const term = q.trim();
    if (!parseTrs(term)) return;
    const ctrl = new AbortController();
    const id = setTimeout(() => {
      plssSearch(term, ctrl.signal)
        .then((hits) => setPlssHits({ q: term, hits }))
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(id);
      ctrl.abort();
    };
  }, [q]);

  // A seed asks once: without this a palette mounted again (Cockpit's phone and desktop layouts) would repeat it.
  useEffect(() => {
    if (seedAsks) useGlobe.setState({ searchAsks: false });
  }, [seedAsks]);

  // One request per ask. Editing the text or closing the palette clears `asking`, which aborts it.
  useEffect(() => {
    if (!asking) return;
    const ctrl = new AbortController();
    geocode(asking, ctrl.signal)
      .catch(() => [])
      .then((hits) => {
        if (ctrl.signal.aborted) return;
        setPlaceHits({ q: asking, hits });
        setAsking("");
      });
    return () => ctrl.abort();
  }, [asking]);

  // The answer lands further down the list: bring the highlight from the asking row to the first place, the way
  // a pointer over it would, so Enter opens it and a screen reader hears it. A highlight moved elsewhere stays.
  useEffect(() => {
    if (!placeHits.hits.length || !document.querySelector('[cmdk-item][data-value="place-search"][aria-selected="true"]')) return;
    const first = document.querySelector('[cmdk-item][data-value^="place:0:"]');
    first?.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    first?.scrollIntoView({ block: "center" });
  }, [placeHits]);

  // One 'search' event per palette session, sent as it closes: how many rows each group showed
  // (bucketed) and which groups, never the query (lib/analytics/events.ts).
  const reportSearch = () =>
    trackSearch(q, {
      objects: objects.length,
      meaning: meaning.length,
      catalog: cards.length,
      plss: sections.length,
      place: places.length,
    });

  const edit = (text: string) => {
    setQ(text);
    if (text.trim() !== asking) setAsking("");
  };

  const close = () => {
    reportSearch();
    setOpen(false);
    edit("");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reportSearch();
        setOpen(o);
        if (!o) edit("");
      }}
    >
      <DialogHeader className="sr-only">
        <DialogTitle>Search</DialogTitle>
        <DialogDescription>Find flights, ships, satellites, cameras and places</DialogDescription>
      </DialogHeader>
      <DialogContent className="hud-panel top-1/4 translate-y-0 overflow-hidden rounded-none! p-0" showCloseButton={false}>
        <Command
          shouldFilter={false}
          className="rounded-none! bg-transparent"
          // Holding Enter down is one press, not a request per key repeat.
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.repeat) e.preventDefault();
          }}
        >
      <CommandInput
        placeholder="callsign, MMSI, satellite, city, T12N R3W S33…"
        value={q}
        onValueChange={edit}
        className="font-mono text-[12px]"
      />
      <div role="status" className="sr-only">
        {asking
          ? `Searching places for ${asking}`
          : answered && term
            ? places.length
              ? `${places.length} ${places.length === 1 ? "place" : "places"} found for ${term}`
              : `No places came back for ${term}`
            : term.length >= MIN_PLACE && !objects.length
              ? "Press Enter to search places"
              : ""}
      </div>
      <CommandList className="max-h-[50vh]">
        <CommandEmpty className="text-[11px] text-muted-foreground">
          {q.length < 2 ? "Type to search loaded objects, places and commands." : "No matches in loaded layers."}
        </CommandEmpty>
        {process.env.BREAKWATER_DROP_IN === "city" && town && (
          <CommandGroup heading="Walk, drive or fly there">
            <CommandItem
              value={`town-drop:${town.name}`}
              onSelect={() => {
                trackResultOpen("place");
                close();
                dropInAt(town);
              }}
              className="text-[13px] font-medium"
            >
              <ArrowDownToDot className="size-4 text-primary" />
              <span className="truncate text-foreground">Drop in at {shortName(town)}</span>
              <span className="ml-auto truncate pl-3 text-[11px] font-normal text-muted-foreground">{town.name.split(",").slice(1).pop()?.trim()}</span>
            </CommandItem>
          </CommandGroup>
        )}
        {objects.length > 0 && (
          <CommandGroup heading="Objects">
            {objects.map((f) => {
              const p = f.properties;
              const def = LAYER_BY_ID[p.layer];
              return (
                <CommandItem
                  key={`${p.layer}:${p.id}`}
                  value={`${p.layer}:${p.id}`}
                  onSelect={() => {
                    trackResultOpen(p.layer);
                    if (flyToSelection({ layer: p.layer, id: p.id })) trackRecordOpen(p.layer, "search");
                    close();
                  }}
                  className="font-mono text-[11px]"
                >
                  <Radar className="size-3.5" style={{ color: def?.color }} />
                  <span className="text-foreground">{p.name}</span>
                  <span className="ml-auto text-[9px] text-muted-foreground">
                    {def?.label} {p.kind ? `· ${p.kind}` : ""}
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}
        {/* Above every row that arrives late, so Enter after typing asks for the place unless a loaded object matched. */}
        {term.length >= MIN_PLACE && (
          <CommandItem value="place-search" onSelect={() => setAsking(term)} className="mx-1 font-mono text-[11px]">
            <MapPin className="size-3.5 text-muted-foreground" />
            <span className="truncate">
              {asking
                ? `Searching places for “${term}”…`
                : answered && !places.length
                  ? `No places came back for “${term}”. Search again`
                  : `Search places for “${term}”`}
            </span>
          </CommandItem>
        )}
        {meaning.length > 0 && (
          <CommandGroup heading="By meaning (record text, experimental)">
            {meaning.map(({ feature: f, score }) => {
              const p = f.properties;
              const def = LAYER_BY_ID[p.layer];
              return (
                <CommandItem
                  key={`meaning:${p.layer}:${p.id}`}
                  value={`meaning:${p.layer}:${p.id}`}
                  onSelect={() => {
                    trackResultOpen(p.layer);
                    if (flyToSelection({ layer: p.layer, id: p.id })) trackRecordOpen(p.layer, "search");
                    close();
                  }}
                  className="font-mono text-[11px]"
                >
                  <Sparkles className="size-3.5" style={{ color: def?.color }} />
                  <span className="text-foreground">{p.name}</span>
                  <span className="ml-auto text-[9px] text-muted-foreground">
                    {def?.label} · {score.toFixed(2)}
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}
        {cards.length > 0 && (
          <CommandGroup heading="Collections (by meaning of their catalogue card)">
            {cards.map((c) => {
              const def = LAYER_BY_ID[c.layer as keyof typeof LAYER_BY_ID];
              // The card opens its catalogue entry (/catalog#<id>) in a new tab, so the globe keeps
              // its state; a second row offers to show the collection's layer.
              return [
                <CommandItem
                  key={`card:${c.id}`}
                  value={`card:${c.id}`}
                  onSelect={() => {
                    // The catalogue card is the cited record (source, licence, freshness).
                    trackResultOpen("catalog");
                    trackRecordOpen(c.layer, "search");
                    window.open(`/catalog#${encodeURIComponent(c.id)}`, "_blank", "noopener,noreferrer");
                    close();
                  }}
                  className="font-mono text-[11px]"
                >
                  <Library className="size-3.5 text-muted-foreground" />
                  <span className="truncate">{c.title}</span>
                  <span className="ml-auto text-[9px] text-muted-foreground">
                    catalogue · {c.score.toFixed(2)}
                  </span>
                </CommandItem>,
                def ? (
                  <CommandItem
                    key={`card-layer:${c.id}`}
                    value={`card-layer:${c.id}`}
                    onSelect={() => {
                      trackResultOpen(def.id);
                      setLayer(def.id, true);
                      close();
                    }}
                    className="pl-7 font-mono text-[11px] text-muted-foreground"
                  >
                    <span className="truncate">show layer: {def.label}</span>
                  </CommandItem>
                ) : null,
              ];
            })}
          </CommandGroup>
        )}
        {sections.length > 0 && (
          <CommandGroup heading="Survey grid (PLSS)">
            {sections.map((c) => (
              <CommandItem
                key={c.firstDivisionId ?? c.plssId}
                value={`plss:${c.firstDivisionId ?? c.plssId}`}
                onSelect={() => {
                  trackResultOpen("plss");
                  setLayer("plss", true);
                  flyTo(c.lon, c.lat, { height: heightForPlss(c) });
                  close();
                }}
                className="font-mono text-[11px]"
              >
                <Grid3x3 className="size-3.5 text-muted-foreground" />
                <span className="truncate">{c.label}</span>
                <span className="ml-auto text-[9px] text-muted-foreground">{c.section != null ? "section" : "township"}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {places.length > 0 && (
          <CommandGroup heading="Places">
            {places.map((h, i) => [
              <CommandItem
                key={`${h.lat},${h.lon},${i}`}
                value={`place:${i}:${h.name}`}
                onSelect={() => {
                  trackResultOpen("place");
                  flyTo(h.lon, h.lat, { height: heightForPlace(h) });
                  close();
                }}
                className="font-mono text-[11px]"
              >
                <MapPin className="size-3.5 text-primary" />
                <span className="truncate">{h.name}</span>
                <span className="ml-auto text-[9px] text-muted-foreground">{h.type}</span>
              </CommandItem>,
              // A sight, a street or another town has a middle worth landing in; a country, a state or a county has not.
              process.env.BREAKWATER_DROP_IN === "city" && h !== town && !isArea(h) && heightForPlace(h) < 200_000 ? (
                <CommandItem
                  key={`drop:${h.lat},${h.lon},${i}`}
                  value={`place-drop:${i}:${h.name}`}
                  onSelect={() => {
                    trackResultOpen("place");
                    close();
                    dropInAt(h);
                  }}
                  className="pl-7 font-mono text-[11px] text-muted-foreground"
                >
                  <ArrowDownToDot className="size-3.5" />
                  <span className="truncate">Drop in at {shortName(h)}</span>
                </CommandItem>
              ) : null,
              jev && JEV_PLACE_TYPES.has(h.type) ? (
                <CommandItem
                  key={`jev:${h.lat},${h.lon},${i}`}
                  value={`place-jev:${i}:${h.name}`}
                  onSelect={() => {
                    flyTo(h.lon, h.lat, { height: heightForPlace(h) });
                    void askJevAboutPick(h.name.split(",")[0], h);
                    close();
                  }}
                  className="pl-7 font-mono text-[11px] text-muted-foreground"
                >
                  <MessageCircleQuestionMark className="size-3.5" />
                  <span className="truncate">Ask Jev about this place</span>
                </CommandItem>
              ) : null,
            ])}
          </CommandGroup>
        )}
        <CommandGroup heading="Commands">
          {LAYERS.map((l) => (
            <CommandItem
              key={`cmd:${l.id}`}
              value={`cmd:toggle:${l.id} ${l.label}`}
              onSelect={() => {
                setLayer(l.id, !useGlobe.getState().layers[l.id]);
                close();
              }}
              className="font-mono text-[11px]"
            >
              <Terminal className="size-3.5 text-muted-foreground" />
              Toggle {l.label}
            </CommandItem>
          ))}
          <CommandItem value="cmd:live go live now" onSelect={() => (goLive(), close())} className="font-mono text-[11px]">
            <Terminal className="size-3.5 text-muted-foreground" />
            Mission clock: go live
          </CommandItem>
          <CommandItem
            value="cmd:what's here at the camera target point place elevation geology survey"
            onSelect={() => {
              const v = useGlobe.getState().view;
              void openHere(v.lon, v.lat);
              close();
            }}
            className="font-mono text-[11px]"
          >
            <Terminal className="size-3.5 text-muted-foreground" />
            What&apos;s here (camera target; right-click the globe for any point)
          </CommandItem>
          {process.env.BREAKWATER_DROP_IN === "city" && (
            <CommandItem value="cmd:drop in into a city street space dive land" onSelect={() => (close(), startDropIn("keys"))} className="font-mono text-[11px]">
              <Terminal className="size-3.5 text-muted-foreground" />
              Drop in: from space to any street
            </CommandItem>
          )}
          <CommandItem value="cmd:home view" onSelect={() => (homeView(), close())} className="font-mono text-[11px]">
            <Terminal className="size-3.5 text-muted-foreground" />
            Home view
          </CommandItem>
        </CommandGroup>
      </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

/** Camera height for a geocoded place based on its bounding box size. */
export function heightForPlace(h: GeocodeHit): number {
  if (!h.bbox) return 60_000;
  const [w, s, e, n] = h.bbox;
  const span = Math.max(Math.abs(e - w), Math.abs(n - s));
  return Math.min(6_000_000, Math.max(6_000, span * 111_000 * 1.6));
}
