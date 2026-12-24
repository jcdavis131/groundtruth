"use client";
// Drop in as the search palette (components/hud/SearchCommand.tsx) offers it: at a place it found,
// and as a command. On a phone each row is a full touch target.

import { ArrowDownToDot, Terminal } from "lucide-react";
import { CommandItem } from "@/components/ui/command";
import { dropInAt, startDropIn } from "@/lib/dropin/actions";
import { dropEntry } from "@/lib/dropin/entry";
import { dropInPage } from "@/lib/dropin/setting";
import type { Spot } from "@/lib/dropin/url";
import { aimFor } from "./DropIn";

/** `onSelect` closes the palette first, so that the focus can go to the drop-in bar. */
export function DropPlaceItem({ hit, height, value, onSelect }: {
  hit: Spot & { name: string };
  height: number;
  value: string;
  onSelect: () => void;
}) {
  const entry = dropEntry(hit, height);
  if (!entry) return null;
  return (
    <CommandItem
      value={value}
      onSelect={() => {
        onSelect();
        dropInAt(entry.spot);
      }}
      className="pl-7 font-mono text-[11px] text-muted-foreground max-md:min-h-11 pointer-coarse:min-h-11"
    >
      <ArrowDownToDot aria-hidden="true" className="size-3.5" />
      <span className="truncate">{entry.label}</span>
    </CommandItem>
  );
}

export function DropCommandItem({ onSelect }: { onSelect: () => void }) {
  if (!dropInPage()) return null;
  return (
    <CommandItem
      value="cmd:drop in into a city street walk drive land"
      onSelect={() => {
        onSelect();
        // The palette is worked with the keyboard, so the middle of the map aims.
        startDropIn(aimFor(window.matchMedia("(pointer: coarse)").matches, 0));
      }}
      className="font-mono text-[11px] max-md:min-h-11 pointer-coarse:min-h-11"
    >
      <Terminal aria-hidden="true" className="size-3.5 text-muted-foreground" />
      Drop in: from the map to any street
    </CommandItem>
  );
}
