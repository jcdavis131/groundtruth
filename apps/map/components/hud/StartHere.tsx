"use client";

import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, RotateCcw, X } from "lucide-react";
import { useState } from "react";
import FadeContent from "@/components/react-bits/FadeContent";
import { PERSONA_BY_ID } from "@/lib/personas/registry";
import { GUIDE_BY_ID } from "@/lib/personas/guides";
import { useLens } from "@/lib/personas/store";
import { openGuidePanel } from "@/lib/personas/guideActions";
import { isMobileViewport } from "@/lib/hooks/useIsMobile";
import { useMobile } from "@/lib/mobile/store";

const focusStyle = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export default function StartHere({ collapsible = false }: { collapsible?: boolean } = {}) {
  const id = useLens((s) => s.personaId);
  const dismissed = useLens((s) => s.dismissedSteps);
  const progress = useLens((s) => s.guideSteps);
  const [expanded, setExpanded] = useState(false);
  if (!id || dismissed.includes(id)) return null;
  const persona = PERSONA_BY_ID[id];
  const guide = GUIDE_BY_ID[id];
  const index = progress[id] ?? 0;
  const step = guide.steps[index];
  const show = !collapsible || expanded;
  const state = () => useLens.getState();
  const dismiss = () => {
    document.getElementById("professional-lens-trigger")?.focus();
    state().dismissSteps(id);
  };

  const act = () => {
    if ("connect" in step.action) state().setConnectOpen(true);
    else {
      openGuidePanel(step.action.panel);
      if (step.action.panel !== "explore") {
        if (collapsible) {
          document.getElementById("professional-guide-toggle")?.focus();
          setExpanded(false);
        } else if (step.action.panel === "layers") {
          requestAnimationFrame(() => document.getElementById("hud-layers")?.focus());
        }
        if (isMobileViewport()) useMobile.getState().setSheet("tall");
      }
    }
  };

  return (
    <section className="hud-panel pointer-events-auto w-full" aria-label="Professional walkthrough">
      <div className="flex items-center gap-2 px-3 py-1">
        <h2 id="professional-guide-title" tabIndex={-1} className="min-w-0 flex-1 text-[12px] font-medium">
          {collapsible ? (
            <button id="professional-guide-toggle" type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={show} aria-controls="professional-guide-step" className={`flex min-h-11 w-full items-center gap-2 text-left ${focusStyle}`}>
              {show ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
              {persona.title} · Quick start
            </button>
          ) : <span>{persona.title} · Quick start</span>}
        </h2>
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground" aria-label={`Step ${index + 1} of 3`}>{index + 1} / 3</span>
        <button type="button" onClick={dismiss} aria-label="Dismiss walkthrough" className={`flex size-9 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground ${focusStyle}`}><X className="size-3.5" /></button>
      </div>
      {show && (
        <div id="professional-guide-step" className="border-t border-border px-3 pb-2 pt-3">
          <FadeContent key={`${id}-${index}`}>
            <div aria-live="polite" aria-atomic="true">
              <h3 className="hud-display text-[15px] font-semibold leading-snug">{step.title}</h3>
              <p className="mb-3 mt-1.5 text-[12px] leading-relaxed text-muted-foreground">{step.description}</p>
            </div>
          </FadeContent>
          <button type="button" onClick={act} className={`flex min-h-11 w-full items-center justify-between gap-3 border border-primary/30 bg-primary/10 px-3 text-left text-[12px] font-medium text-primary transition-colors hover:bg-primary/20 motion-reduce:transition-none ${focusStyle}`}>
            {step.action.label}<ArrowRight className="size-4 shrink-0" aria-hidden="true" />
          </button>
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
            {index > 0 ? (
              <button type="button" onClick={() => state().setGuideStep(id, index - 1)} className={`flex min-h-10 items-center gap-1 text-muted-foreground hover:text-foreground ${focusStyle}`}><ArrowLeft className="size-3" aria-hidden="true" />Back</button>
            ) : <button type="button" onClick={() => state().setPickerOpen(true)} className={`min-h-10 text-muted-foreground hover:text-foreground ${focusStyle}`}>Change field</button>}
            {index < 2 ? (
              <button type="button" onClick={() => state().setGuideStep(id, index + 1)} className={`flex min-h-10 items-center gap-1 text-muted-foreground hover:text-foreground ${focusStyle}`}>Next step<ArrowRight className="size-3" aria-hidden="true" /></button>
            ) : <button type="button" onClick={dismiss} className={`min-h-10 text-muted-foreground hover:text-foreground ${focusStyle}`}>Finish walkthrough</button>}
          </div>
          {index === 2 && <button type="button" onClick={() => { document.getElementById("professional-guide-title")?.focus(); state().restartGuide(id); }} className={`flex min-h-8 items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground ${focusStyle}`}><RotateCcw className="size-3" aria-hidden="true" />Start again</button>}
        </div>
      )}
    </section>
  );
}
