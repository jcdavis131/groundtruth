"use client";
// "Who is looking?" The first thing a new visitor sees, and reachable any time
// from the Lens button. One row per lens: who it is for, what it turns on,
// where it lands. Choosing applies the lens; "Just explore" is the old default.
//
// Almanac layout: a ruled list on the sheet, no boxed cards. Water & ecology
// leads because the atlas was first built for aquatic biologists surveying
// rivers; the registry order is left as it is for everything else that reads it.

import { CandlestickChart, Droplets, Globe2, Home, Landmark, Layers, LineChart, Ship, type LucideIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LAYER_BY_ID } from "@/lib/layers";
import { PERSONAS, type Persona } from "@/lib/personas/registry";
import { applyPersona, useLens } from "@/lib/personas/store";

const ICONS: Record<Persona["icon"], LucideIcon> = { Home, LineChart, CandlestickChart, Droplets, Ship, Landmark, Layers, Globe2 };

const LEAD_ID = "water";
const ORDERED: Persona[] = [
  ...PERSONAS.filter((p) => p.id === LEAD_ID),
  ...PERSONAS.filter((p) => p.id !== LEAD_ID),
];

export default function PersonaPicker() {
  const open = useLens((s) => s.pickerOpen);
  const setOpen = useLens((s) => s.setPickerOpen);
  const current = useLens((s) => s.personaId);
  const firstRun = current == null;
  return (
    <Dialog open={open} onOpenChange={(o) => setOpen(o)}>
      <DialogContent
        className="hud-panel max-h-[88vh] w-[min(820px,calc(100vw-24px))] overflow-y-auto rounded-none border-t-2 border-t-foreground p-0 sm:max-w-[820px]"
        showCloseButton={!firstRun}
      >
        <DialogHeader className="border-b-2 border-b-[var(--rule-firm)] px-6 pb-4 pt-5">
          <DialogTitle className="hud-display text-[26px] font-semibold leading-none tracking-[-0.02em] text-foreground">
            {firstRun ? "Who is looking?" : "Change lens"}
          </DialogTitle>
          <DialogDescription className="mt-2 max-w-[60ch] text-[13px] leading-snug text-muted-foreground">
            A lens turns on the layers you need, lands you somewhere useful and opens the right panel. Every layer stays one tap away; change lens any time.
          </DialogDescription>
        </DialogHeader>
        <ul className="grid sm:grid-cols-2">
          {ORDERED.map((p, i) => {
            const Icon = ICONS[p.icon];
            const active = p.id === current;
            const lead = i === 0;
            return (
              <li key={p.id} className={`border-b border-border ${lead ? "sm:col-span-2" : "sm:even:border-r"}`}>
                <button
                  type="button"
                  onClick={() => applyPersona(p.id)}
                  className={`flex w-full items-start gap-4 px-6 text-left transition-[background-color] duration-150 hover:bg-accent active:bg-muted ${lead ? "py-5" : "min-h-[112px] py-4"} ${active ? "bg-accent shadow-[inset_3px_0_0_var(--primary)]" : ""}`}
                  aria-pressed={active}
                >
                  <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center text-foreground">
                    <Icon className="size-5" style={{ color: p.color }} aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className={`hud-display block font-semibold leading-tight tracking-[-0.01em] text-foreground ${lead ? "text-[20px]" : "text-[16px]"}`}>
                      {p.title}
                    </span>
                    <span className="mt-0.5 block text-[13px] text-muted-foreground">{p.who}</span>
                    <span className={`mt-1.5 block text-[13px] leading-snug text-foreground ${lead ? "max-w-[64ch]" : ""}`}>{p.tagline}</span>
                    <span className="mt-1.5 block text-[12px] leading-snug text-muted-foreground">
                      Turns on {p.layers.map((l) => LAYER_BY_ID[l]?.label ?? l).join(", ")}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-muted-foreground">Lands on {p.start.label}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="space-y-1.5 px-6 py-4 text-[12px] leading-snug text-muted-foreground">
          <p>
            An embedding puts places and ideas whose text means similar things side by side. Constructs are the groupings that have no single layer of their own.
          </p>
          <p>
            Lenses are starting points. Permalinks carry <code>lens=</code>; say &ldquo;I&rsquo;m a hydrologist&rdquo; or &ldquo;switch lens to trader&rdquo; to change by voice.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
