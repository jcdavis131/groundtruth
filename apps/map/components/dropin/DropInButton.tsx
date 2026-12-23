"use client";
// "Drop in": the way from the map into the game. Renders nothing unless the build has it on
// (lib/dropin/setting.ts).

import { ArrowDownToDot } from "lucide-react";
import { dropInAt, startDropIn } from "@/lib/dropin/actions";
import { canDropAt } from "@/lib/dropin/city";
import { dropInOn } from "@/lib/dropin/setting";
import type { Spot } from "@/lib/dropin/url";
import { useGlobe } from "@/lib/store/globe";
import { useHere } from "@/lib/whatshere/here";
import { aimFor } from "./DropIn";

export default function DropInButton({ spot, className = "", iconClassName = "size-4 shrink-0", onSelect }: {
  /** Drop in at this place. Without it: at the selected place, or the visitor picks a spot. */
  spot?: Spot;
  className?: string;
  iconClassName?: string;
  onSelect?: () => void;
}) {
  const ready = useGlobe((s) => s.ready);
  const selected = useGlobe((s) => s.selected != null);
  const here = useHere((s) => s.pick != null);
  if (!dropInOn() || (spot && !canDropAt(spot))) return null;
  const known = spot != null || selected || here;
  return (
    <button
      type="button"
      disabled={!ready}
      title={known ? "Play at this place" : "Pick a spot to play"}
      className={`${className} disabled:opacity-50`}
      onClick={(event) => {
        onSelect?.();
        if (spot) dropInAt(spot);
        else startDropIn(aimFor(window.matchMedia("(pointer: coarse)").matches, event.detail));
      }}
    >
      <ArrowDownToDot aria-hidden="true" className={iconClassName} />
      {known ? "Drop in here" : "Drop in"}
    </button>
  );
}
