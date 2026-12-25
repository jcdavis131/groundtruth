"use client";
// Explore: the tour, what is happening now, the choice of a field, prepared places (each one a permalink) and the
// loaded data as files. Eight places first; the others are one tap away.

import { useState, type ReactNode } from "react";
import { ArrowRight, ChevronDown, Compass, Download, Link2, Play, Zap, type LucideIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LAYER_BY_ID } from "@/lib/layers";
import { FEATURED, PRESETS, PRESET_GROUPS, presetShare, presetTarget, type Preset } from "@/lib/explore/presets";
import { exportAreas, exportChips, exportGauges, exportTrade } from "@/lib/explore/export";
import { applyShare, copyLink, shareUrl } from "@/lib/globe/share";
import { useTeleport } from "@/lib/live/teleportStore";
import { useGlobe } from "@/lib/store/globe";
import { useLens } from "@/lib/personas/store";
import { PERSONA_BY_ID } from "@/lib/personas/registry";

const focusStyle = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const buttonStyle = `inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-border px-3 text-[13px] text-foreground hover:bg-accent disabled:opacity-50 ${focusStyle}`;
const headingStyle = "hud-display text-[15px] font-semibold text-foreground";

export function goTo(p: Preset) {
  void presetTarget(p).then((s) => applyShare(s));
  useGlobe.getState().pushLog({ level: "info", text: `Explore → ${p.title}, ${p.region}` });
  useGlobe.getState().setExploreOpen(false);
}

function Place({ preset: p }: { preset: Preset }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyLink(shareUrl(presetShare(p)))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else {
      // The link is on the map's own screen then, which this window covers.
      useGlobe.getState().setExploreOpen(false);
    }
  };
  return (
    <li className="flex items-start rounded-md border border-border">
      <button type="button" onClick={() => goTo(p)} className={`min-h-11 min-w-0 flex-1 rounded-md p-3 text-left hover:bg-accent ${focusStyle}`}>
        <span className="hud-display block text-[15px] font-semibold leading-tight text-foreground">{p.title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{p.region}</span>
        <span className="mt-1.5 block text-[13px] leading-snug text-foreground">{p.blurb}</span>
        <span className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          {p.layers.map((id) => (
            <span key={id} className="inline-flex items-center gap-1">
              <span aria-hidden="true" className="size-1.5 rounded-full" style={{ background: LAYER_BY_ID[id]?.color }} />
              {LAYER_BY_ID[id]?.label ?? id}
            </span>
          ))}
        </span>
      </button>
      <button type="button" onClick={() => void copy()} title="Copy link to this place" aria-label={`Copy link to ${p.title}`} className={`flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground ${focusStyle}`}>
        {copied ? <span role="status" className="text-xs text-foreground">Copied</span> : <Link2 aria-hidden="true" className="size-4" />}
      </button>
    </li>
  );
}

const places = (list: Preset[]) => <ul className="grid gap-2 sm:grid-cols-2">{list.map((p) => <Place key={p.id} preset={p} />)}</ul>;

function Start({ icon: Icon, onClick, children }: { icon: LucideIcon; onClick: () => void; children: ReactNode }) {
  const ready = useGlobe((s) => s.ready);
  return (
    <button type="button" disabled={!ready} onClick={() => { useGlobe.getState().setExploreOpen(false); onClick(); }} className={`${buttonStyle} flex-1`}>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {children}
    </button>
  );
}

export function startTour() {
  useGlobe.getState().setTour({ active: true, index: 0, startedAt: Date.now(), paused: false });
}

/** To where the world is doing something unusual right now. */
export function liveNow() {
  // One thing drives the camera at a time.
  if (useGlobe.getState().tour.active) useGlobe.getState().setTour({ active: false, paused: false });
  const teleport = useTeleport.getState();
  // A card that never got its list asks again.
  if (teleport.active && teleport.items.length) teleport.next();
  else void teleport.start();
}

function Files() {
  const status = useGlobe((s) => s.status);
  const [none, setNone] = useState<string | null>(null);
  const files: Array<[string, () => string | null, number | undefined]> = [
    ["Gauges CSV", exportGauges, status.water?.count],
    ["Turbidity chips GeoJSON", exportChips, status.turbidity?.count],
    ["Counties CSV", exportAreas, Math.max(status.realestate?.count ?? 0, status.commerce?.count ?? 0)],
    ["Ports & crossings CSV", exportTrade, status.trade?.count],
  ];
  return (
    <section aria-labelledby="explore-files">
      <h3 id="explore-files" className={`${headingStyle} mb-2`}>Files of what is loaded</h3>
      <div className="flex flex-wrap gap-2">
        {files.map(([label, save, count]) => (
          <button key={label} type="button" onClick={() => setNone(save())} className={buttonStyle}>
            <Download aria-hidden="true" className="size-4 shrink-0" />{label}{count ? ` (${count.toLocaleString()})` : ""}
          </button>
        ))}
      </div>
      <p role="status" className="text-[13px] text-foreground not-empty:mt-2">{none}</p>
    </section>
  );
}

export default function ExploreDialog() {
  const open = useGlobe((s) => s.exploreOpen);
  const setOpen = useGlobe((s) => s.setExploreOpen);
  const [more, setMore] = useState(false);
  const personaId = useLens((s) => s.personaId);
  // "explorer" is what a visitor has who chose no field.
  const persona = personaId && personaId !== "explorer" ? PERSONA_BY_ID[personaId] : null;
  const own = persona ? persona.presets.map((id) => PRESETS.find((p) => p.id === id)).filter((p): p is Preset => !!p) : [];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="hud-panel max-h-[88dvh] w-[min(760px,calc(100vw-24px))] gap-0 overflow-y-auto rounded-none p-0 sm:max-w-[760px]">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle className="hud-display flex items-center gap-2 text-lg text-foreground">
            <Compass aria-hidden="true" className="size-4" /> Explore
          </DialogTitle>
          <DialogDescription className="text-[13px] text-muted-foreground">Places with the right layers on. Each one is a link you can send.</DialogDescription>
        </DialogHeader>

        <div className="space-y-5 px-5 py-4">
          <div className="flex gap-2">
            <Start icon={Play} onClick={startTour}>Play the tour</Start>
            <Start icon={Zap} onClick={liveNow}>Live now</Start>
          </div>

          <section aria-labelledby="explore-own">
            <h3 id="explore-own" className={`${headingStyle} mb-2`}>{persona ? `For your field: ${persona.title}` : "For your work"}</h3>
            <div className="flex flex-wrap gap-2">
              {own.map((p) => <button key={p.id} type="button" onClick={() => goTo(p)} title={p.blurb} className={buttonStyle}>{p.title}</button>)}
              <button type="button" aria-haspopup="dialog" title="Start with the layers, a place and a walkthrough for your work" onClick={() => { setOpen(false); useLens.getState().setPickerOpen(true); }} className={buttonStyle}>
                {persona ? "Change field" : "Choose a field"}
                <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
              </button>
            </div>
          </section>

          <section aria-labelledby="explore-places" className="space-y-3">
            <h3 id="explore-places" className={headingStyle}>Places</h3>
            {places(FEATURED)}
            <button type="button" aria-expanded={more} aria-controls={more ? "explore-more" : undefined} onClick={() => setMore(!more)} className={`${buttonStyle} w-full justify-between`}>
              {more ? "Fewer places" : `More places (${PRESETS.length - FEATURED.length})`}
              <ChevronDown aria-hidden="true" className={`size-4 ${more ? "rotate-180" : ""}`} />
            </button>
            {more && (
              <div id="explore-more" className="space-y-4">
                {PRESET_GROUPS.map((g) => {
                  const rest = g.presets.filter((p) => !FEATURED.includes(p));
                  return rest.length > 0 && <section key={g.title} aria-label={g.title}><h4 className="mb-1.5 text-[13px] text-muted-foreground">{g.title}</h4>{places(rest)}</section>;
                })}
              </div>
            )}
          </section>

          <button type="button" onClick={() => { setOpen(false); useLens.getState().setConnectOpen(true); }} className={`${buttonStyle} w-full justify-between`}>
            Use in your business
            <ArrowRight aria-hidden="true" className="size-4" />
          </button>

          <Files />
        </div>
      </DialogContent>
    </Dialog>
  );
}
