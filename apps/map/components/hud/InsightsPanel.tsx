"use client";
// Insights: the brief engine's findings for the county under the camera, as the
// first lines of the market report. Resolves the camera target to a county
// through the fabric stack and pulls /api/brief — the same deterministic,
// severity-ranked findings the place pages carry. Alerts first, then watches,
// then notes; three to begin with, and all of them with the arithmetic behind
// each one tap away. Refetches only when the camera settles somewhere else.

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useGlobe } from "@/lib/store/globe";

export interface BriefFinding {
  id: string;
  severity: "alert" | "watch" | "note";
  sentence: string;
  arithmetic?: string[];
  citation?: string;
  period?: string;
}

export interface BriefData {
  scopeName: string;
  generatedAt: string;
  findings: BriefFinding[];
}

const SEVERITY: Record<BriefFinding["severity"], { order: number; color: string; label: string }> = {
  alert: { order: 0, color: "var(--alert)", label: "Alert" },
  watch: { order: 1, color: "var(--warn)", label: "Watch" },
  note: { order: 2, color: "var(--muted-foreground)", label: "Note" },
};
/** This many stand at the top of the report; the others are one tap away. */
const FIRST = 3;

/** Minutes since the brief was generated, in the reader's words. */
function freshness(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} hr ago` : `${Math.floor(h / 24)} d ago`;
}

async function countyFor(lon: number, lat: number): Promise<{ fips: string; name: string } | null> {
  const r = await fetch(`/api/fabric?op=stack&lon=${lon.toFixed(4)}&lat=${lat.toFixed(4)}`);
  if (!r.ok) throw new Error(`fabric ${r.status}`);
  const j = await r.json();
  const nodes: Array<{ kind?: string; name?: string; code?: string }> = j?.data?.nodes ?? j?.nodes ?? [];
  const county = nodes.find((n) => n.kind === "county" && n.code);
  return county?.code ? { fips: county.code, name: county.name ?? `County ${county.code}` } : null;
}

async function briefFor(fips: string): Promise<BriefData> {
  const r = await fetch(`/api/brief?scope=county:${fips}`);
  if (!r.ok) throw new Error(`brief ${r.status}`);
  const j = await r.json();
  const d = j?.data ?? j;
  return {
    scopeName: d.scopeName ?? `County ${fips}`,
    generatedAt: d.generatedAt ?? new Date().toISOString(),
    findings: Array.isArray(d.findings) ? d.findings : [],
  };
}

/** What the county's brief says: the gravest first, three to begin with. */
export function Findings({ brief }: { brief: BriefData }) {
  const [all, setAll] = useState(false);
  const findings = [...brief.findings].sort((a, b) => SEVERITY[a.severity].order - SEVERITY[b.severity].order);
  if (!findings.length) return <p className="mt-1 text-[13px] text-muted-foreground">No findings for {brief.scopeName} in the latest brief.</p>;
  return (
    <>
      <ul id="insights-list" className="mt-1.5 space-y-2">
        {(all ? findings : findings.slice(0, FIRST)).map((f) => (
          <li key={f.id} className="text-[13px] leading-snug text-foreground">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="size-2 shrink-0 rounded-full" style={{ background: SEVERITY[f.severity].color }} aria-hidden />
              {SEVERITY[f.severity].label}
              {f.period && <span className="ml-auto tabular-nums">{f.period}</span>}
            </span>
            {f.sentence}
            {all && f.arithmetic && f.arithmetic.length > 0 && <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground">{f.arithmetic.join(" · ")}</span>}
            {all && f.citation && <span className="mt-0.5 block text-xs text-muted-foreground">Basis: {f.citation}</span>}
          </li>
        ))}
      </ul>
      <button
        type="button"
        aria-expanded={all}
        aria-controls="insights-list"
        onClick={() => setAll(!all)}
        className="mt-1.5 flex min-h-11 w-full items-center justify-between rounded-md border border-border px-3 text-[13px] text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {all ? "Fewer insights" : `How they are worked out${findings.length > FIRST ? `, and ${findings.length - FIRST} more` : ""}`}
        <ChevronDown aria-hidden="true" className={`size-4 ${all ? "rotate-180" : ""}`} />
      </button>
    </>
  );
}

export default function Insights() {
  const view = useGlobe((s) => s.view);
  const [brief, setBrief] = useState<BriefData | null>(null);
  const [state, setState] = useState<"reading" | "ready" | "none">("reading");
  const [error, setError] = useState<string | null>(null);

  // Follow the camera: when it settles on a rounded point for 1.2 s, resolve the county and pull its
  // brief. Two decimals (about 1 km) keep a slow pan from asking again every frame.
  useEffect(() => {
    // An answer for a place the camera has left must not be written over the newer one.
    let stale = false;
    const timer = window.setTimeout(async () => {
      setError(null);
      try {
        const county = await countyFor(view.lon, view.lat);
        const next = county && !stale ? await briefFor(county.fips) : null;
        if (stale) return;
        setBrief(next);
        setState(next ? "ready" : "none");
      } catch (e) {
        if (!stale) setError(e instanceof Error ? e.message : "no answer");
      }
    }, 1200);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [`${view.lat.toFixed(2)},${view.lon.toFixed(2)}`]);

  // The brief knows counties of the United States only; elsewhere the report starts with its own lines.
  if (!error && state === "none") return null;
  return (
    <section aria-label="Insights" className="border-b border-border/60 px-4 py-3">
      <h3 className="hud-label">Insights{brief && !error ? ` · ${brief.scopeName}` : ""}</h3>
      {error ? (
        <p className="mt-1 text-[13px] text-muted-foreground">Insights did not answer: {error.slice(0, 80)}</p>
      ) : brief ? (
        <>
          <Findings key={brief.scopeName} brief={brief} />
          <p className="mt-1 text-xs text-muted-foreground">Brief generated {freshness(brief.generatedAt)}</p>
        </>
      ) : (
        <p className="mt-1 text-[13px] text-muted-foreground">Asking for the county&apos;s findings…</p>
      )}
    </section>
  );
}
