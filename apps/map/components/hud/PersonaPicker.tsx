"use client";

import { useRef } from "react";
import { ArrowDownToDot, ArrowRight, CandlestickChart, Droplets, Globe2, Home, Landmark, Layers, LineChart, Ship, type LucideIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { dropInBusy, startDropIn } from "@/lib/dropin/door";
import FadeContent from "@/components/react-bits/FadeContent";
import { PERSONAS, PERSONA_BY_ID, type Persona, type PersonaId } from "@/lib/personas/registry";
import { GUIDE_BY_ID } from "@/lib/personas/guides";
import { applyPersona, useLens } from "@/lib/personas/store";
import { openPanels, useMobile } from "@/lib/mobile/store";
import { isMobileViewport } from "@/lib/hooks/useIsMobile";
import { setPanel } from "@/lib/personas/actions";

const ICONS: Record<Persona["icon"], LucideIcon> = { Home, LineChart, CandlestickChart, Droplets, Ship, Landmark, Layers, Globe2 };
const PROFESSIONALS = PERSONAS.filter((p) => p.id !== "explorer");
const focusStyle = "focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-primary";

export default function PersonaPicker() {
  const open = useLens((s) => s.pickerOpen);
  const setOpen = useLens((s) => s.setPickerOpen);
  const current = useLens((s) => s.personaId);
  const launched = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);

  const choose = (id: PersonaId) => {
    launched.current = id !== "explorer";
    applyPersona(id);
    if (id !== "explorer") useLens.getState().resumeGuide(id);
    if (isMobileViewport()) useMobile.getState().setSheet("half");
  };
  const resume = () => {
    if (!current) return;
    launched.current = true;
    useLens.getState().resumeGuide(current);
    // A phone's guide lives in the panel sheet; reveal it without moving the map.
    if (isMobileViewport()) {
      if (openPanels().length === 0) setPanel(PERSONA_BY_ID[current].open ?? "layers", true);
      useMobile.getState().setSheet("half");
    }
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        initialFocus={title}
        finalFocus={() => {
          // Written out, so that a build without the city page has none of it (lib/dropin/setting.ts).
          if (process.env.BREAKWATER_DROP_IN === "city" && dropInBusy()) return document.querySelector<HTMLElement>("[data-drop-in]") ?? true;
          const guide = launched.current;
          launched.current = false;
          if (!guide) return true;
          const target = document.getElementById("professional-guide-title");
          target?.scrollIntoView({ block: "nearest", behavior: "auto" });
          return target ?? document.getElementById("professional-lens-trigger") ?? true;
        }}
        className="hud-panel max-h-[88dvh] w-[min(640px,calc(100vw-24px))] gap-0 overflow-y-auto rounded-none border-t-2 border-t-foreground p-0 sm:max-w-[640px] motion-reduce:animate-none"
      >
        <DialogHeader className="border-b border-border px-5 pb-5 pt-6 sm:px-6">
          <span className="hud-label text-muted-foreground">arxiviq · For your work</span>
          <DialogTitle ref={title} tabIndex={-1} className="hud-display pr-5 text-[28px] font-semibold leading-tight tracking-[-0.03em] outline-none">
            {current ? "Make the map yours." : "Your work. In context."}
          </DialogTitle>
          <DialogDescription className="max-w-[48ch] text-[13px] leading-relaxed">
            Choose your field. Start with a real place and a short walkthrough.
          </DialogDescription>
        </DialogHeader>
        <FadeContent>
          {process.env.BREAKWATER_DROP_IN === "city" && (
            <button
              type="button"
              onClick={() => { setOpen(false); startDropIn(window.matchMedia("(pointer: coarse)").matches ? "touch" : "mouse"); }}
              className={`group flex min-h-[72px] w-full items-center gap-3 border-b border-border bg-primary/10 px-5 py-4 text-left hover:bg-primary/20 sm:px-6 ${focusStyle}`}
            >
              <ArrowDownToDot className="size-5 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="hud-display block text-[15px] font-semibold">Drop into a city</span>
                <span className="mt-1 block text-[12px] leading-snug text-muted-foreground">Fall from space to the street. Start in Austin, or anywhere.</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          )}
          <ul className="grid sm:grid-cols-2">
            {PROFESSIONALS.map((p) => {
              const Icon = ICONS[p.icon];
              const active = p.id === current;
              return (
                <li key={p.id} className="border-b border-border sm:odd:border-r">
                  <button
                    type="button"
                    onClick={() => choose(p.id)}
                    aria-pressed={active}
                    className={`group flex min-h-[88px] w-full items-center gap-3 px-5 py-4 text-left transition-colors duration-150 hover:bg-accent active:bg-muted motion-reduce:transition-none sm:px-6 ${focusStyle} ${active ? "bg-accent shadow-[inset_3px_0_0_var(--primary)]" : ""}`}
                  >
                    <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="hud-display block text-[15px] font-semibold">{p.title}</span>
                      <span className="mt-1 block text-[12px] leading-snug text-muted-foreground">{GUIDE_BY_ID[p.id].outcome}</span>
                    </span>
                    <ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transform-none" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
            <li className="border-b border-border">
              <button type="button" onClick={() => choose("explorer")} className={`flex min-h-[88px] w-full items-center gap-3 px-5 py-4 text-left hover:bg-accent sm:px-6 ${focusStyle}`}>
                <Globe2 className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>
                  <span className="hud-display block text-[15px] font-semibold">Just explore</span>
                  <span className="mt-1 block text-[12px] text-muted-foreground">Start with the whole planet.</span>
                </span>
              </button>
            </li>
          </ul>
        </FadeContent>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 text-[12px] sm:px-6">
          {current ? (
            <button type="button" onClick={resume} className={`min-h-11 text-muted-foreground hover:text-foreground ${focusStyle}`}>
              Resume {PERSONA_BY_ID[current].short.toLowerCase()} walkthrough
            </button>
          ) : <span className="py-2 text-muted-foreground">Change your field any time.</span>}
          <button type="button" onClick={() => { setOpen(false); useLens.getState().setConnectOpen(true); }} className={`flex min-h-11 items-center gap-2 font-medium text-primary ${focusStyle}`}>
            Use in your business <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
