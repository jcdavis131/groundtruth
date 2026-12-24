"use client";
// Copies the link that lands others at a spot (lib/dropin/link.ts).

import { Link2 } from "lucide-react";
import { useState } from "react";
import { dropLink } from "@/lib/dropin/link";
import { dropInPage } from "@/lib/dropin/setting";
import type { Spot } from "@/lib/dropin/url";
import { useGlobe } from "@/lib/store/globe";

/** What to say after a try: that it is copied, or the link itself, to copy by hand. */
export async function copyLink(path: string): Promise<string> {
  const url = window.location.origin + path;
  try {
    // Missing altogether on a page without https.
    await navigator.clipboard.writeText(url);
    return "Link copied";
  } catch {
    return url;
  }
}

export default function DropLinkButton({ spot, className = "" }: { spot: Spot; className?: string }) {
  const [said, setSaid] = useState<{ place: string; words: string } | null>(null);
  if (!dropInPage() || !dropLink(spot)) return null;
  const place = `${spot.lat},${spot.lon}`;
  const copy = async () => {
    // Whoever opens it looks the way this map does.
    const link = dropLink(spot, useGlobe.getState().view.heading);
    if (link) setSaid({ place, words: await copyLink(link) });
  };
  return (
    <>
      <button type="button" onClick={() => void copy()} title="Whoever opens it lands at this spot" className={className}>
        <Link2 aria-hidden="true" className="size-3.5 shrink-0" /> Copy a link to this spot
      </button>
      {/* Words about another place than the one now shown would be wrong. */}
      <p role="status" className="select-text break-all text-center text-[12px] text-muted-foreground">{said?.place === place ? said.words : ""}</p>
    </>
  );
}
