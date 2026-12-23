"use client";
// The link that drops others in at a spot. The map takes it from ./Door, the city page from here.

import { useState } from "react";
import { cityOn } from "@/lib/dropin/setting";
import { dropLink, type Spot } from "@/lib/dropin/cityUrl";

/** Copies a link that lands others in the same spot. */
export default function DropLinkButton({ spot, className = "" }: { spot: Spot; className?: string }) {
  const [said, setSaid] = useState<string | null>(null);
  const link = cityOn() ? dropLink(spot) : null;
  if (!link) return null;
  const copy = () => {
    const url = window.location.origin + link;
    navigator.clipboard.writeText(url).then(() => setSaid("Link copied"), () => setSaid(url));
  };
  return (
    <button type="button" onClick={copy} title="Whoever opens it drops in at this spot" className={className}>
      <span role="status" className="select-text break-all">{said ?? "Copy drop-in link"}</span>
    </button>
  );
}
