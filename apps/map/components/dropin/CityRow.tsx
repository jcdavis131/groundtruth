"use client";
// "Drop into a city" in the first-visit chooser (components/hud/PersonaPicker.tsx). It always lets the
// visitor pick, with the starting places at hand, even while something on the map is selected.

import { ArrowDownToDot, ArrowRight } from "lucide-react";
import { startDropIn } from "@/lib/dropin/actions";
import { dropInPage } from "@/lib/dropin/setting";
import { aimFor } from "./DropIn";

export default function CityRow({ onStart, className = "" }: { onStart: () => void; className?: string }) {
  if (!dropInPage()) return null;
  return (
    <button
      type="button"
      onClick={(event) => {
        onStart();
        startDropIn(aimFor(window.matchMedia("(pointer: coarse)").matches, event.detail), true);
      }}
      className={`flex min-h-[72px] w-full items-center gap-3 border-b border-border bg-primary/10 px-5 py-4 text-left hover:bg-primary/20 sm:px-6 ${className}`}
    >
      <ArrowDownToDot className="size-5 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="hud-display block text-[15px] font-semibold">Drop into a city</span>
        <span className="mt-1 block text-[12px] leading-snug text-muted-foreground">From the map down to the street. Start in Austin, Paris or Tokyo, or pick any place.</span>
      </span>
      <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}
