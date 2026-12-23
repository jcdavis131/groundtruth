"use client";
// "Drop in": the way from the map into a city. The rest of the map takes it from ./DropInButton.
// Renders nothing unless the build has it on
// (lib/dropin/setting.ts).

import { ArrowDownToDot } from "lucide-react";
import { dropInAt, startDropIn } from "@/lib/dropin/work";
import { dropInOn } from "@/lib/dropin/setting";
import type { Spot } from "@/lib/dropin/cityUrl";
import { useGlobe } from "@/lib/store/globe";
import { useHere } from "@/lib/whatshere/here";
import { aimFor } from "./aim";

export interface ButtonProps {
  /** Drop in at this place. Without it: at the selected place, or the visitor picks a spot. */
  spot?: Spot;
  className?: string;
  iconClassName?: string;
  onSelect?: () => void;
}

export default function DropInButton({ spot, className = "", iconClassName = "size-4 shrink-0", onSelect }: ButtonProps) {
  const ready = useGlobe((s) => s.ready);
  const selected = useGlobe((s) => s.selected != null);
  const here = useHere((s) => s.pick != null);
  if (!dropInOn()) return null;
  const known = spot != null || selected || here;
  return (
    <button
      type="button"
      disabled={!ready}
      title={known ? "Fall from here to the street" : "Fall from space to any street"}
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
