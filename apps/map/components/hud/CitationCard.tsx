"use client";
// The handover moment for a selected record: what this is, who published
// it, when it was seen, and the three next actions (copy the citation,
// share the view, look at another place). Reuses the record's own
// provenance fields; adds no claim the record does not already carry.
// Missing source/date stays missing, said plainly.

import { useState } from "react";
import { Check, Copy, Search, Share2 } from "lucide-react";
import { useGlobe } from "@/lib/store/globe";
import { setPanel } from "@/lib/personas/actions";

export interface CitationInput {
  name: string;
  layerLabel: string;
  kind?: string | null;
  source?: string | null;
  observedAt?: string | number | null;
  simulated?: boolean;
}

/** Plain-text citation a reader can paste anywhere. Pure, so it is tested. */
export function citationText(r: CitationInput): string {
  const what = r.kind ? `${r.layerLabel}, ${r.kind}` : r.layerLabel;
  const lines = [`${r.name} (${what}) — Embedding Atlas`];
  lines.push(r.source ? `Source: ${r.source}` : "Source: not named on this record.");
  if (r.observedAt) {
    const d = new Date(r.observedAt);
    lines.push(
      Number.isNaN(d.getTime())
        ? `Seen: ${String(r.observedAt)}`
        : `Seen: ${d.toISOString().replace("T", " ").slice(0, 16)} UTC`,
    );
  } else {
    lines.push("Seen: no date on this record.");
  }
  if (r.simulated) lines.push("Simulated record, not a measurement.");
  lines.push("Missing means missing: fields the source does not publish are left out, not filled in.");
  return lines.join("\n");
}

export default function CitationCard({ record }: { record: CitationInput }) {
  const [copied, setCopied] = useState(false);
  const setSearchOpen = useGlobe((s) => s.setSearchOpen);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(citationText(record));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <section aria-label="Citation and next steps" className="border-b border-border px-3 py-2.5">
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {record.source ? (
          <>
            Published by <span className="text-foreground/85">{record.source}</span>
            {record.observedAt ? <> · seen {new Date(record.observedAt).toISOString().slice(0, 10)}</> : <> · no date on this record</>}.
          </>
        ) : (
          <>No source named on this record.</>
        )}{" "}
        What the source leaves out stays out.
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" onClick={copy} className="hud-btn min-h-9 px-2.5 text-[12px] focus-visible:outline-2 focus-visible:outline-primary">
          {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          {copied ? "Copied" : "Copy citation"}
        </button>
        <button
          type="button"
          onClick={() => setPanel("share", true)}
          className="hud-btn min-h-9 px-2.5 text-[12px] focus-visible:outline-2 focus-visible:outline-primary"
        >
          <Share2 className="size-3.5" aria-hidden /> Share view
        </button>
        <button
          type="button"
          onClick={() => setSearchOpen(true, "")}
          className="hud-btn min-h-9 px-2.5 text-[12px] focus-visible:outline-2 focus-visible:outline-primary"
        >
          <Search className="size-3.5" aria-hidden /> Next place
        </button>
      </div>
      <span aria-live="polite" className="sr-only">
        {copied ? "Citation copied" : ""}
      </span>
    </section>
  );
}
