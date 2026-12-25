"use client";
// Insights: the brief engine's findings for the county or the state a market
// report is about, as its first lines. They come from /api/brief, the same
// deterministic, severity-ranked findings the place pages carry. Alerts first,
// then watches, then notes; three to begin with, and all of them with the
// arithmetic behind each one tap away.

import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { MarketReport } from "@/lib/economy/report";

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

/** The states' FIPS codes with their postal codes, which the brief asks for. */
const POSTAL = Object.fromEntries(
  "01AL 02AK 04AZ 05AR 06CA 08CO 09CT 10DE 11DC 12FL 13GA 15HI 16ID 17IL 18IN 19IA 20KS 21KY 22LA 23ME 24MD 25MA 26MI 27MN 28MS 29MO 30MT 31NE 32NV 33NH 34NJ 35NM 36NY 37NC 38ND 39OH 40OK 41OR 42PA 44RI 45SC 46SD 47TN 48TX 49UT 50VT 51VA 53WA 54WV 55WI 56WY 72PR"
    .split(" ").map((code) => [code.slice(0, 2), code.slice(2)]),
);

/** What /api/brief is asked for: the place the report is about, so that its first lines speak of nowhere else. */
export function briefScope(area: Pick<NonNullable<MarketReport["area"]>, "level" | "geoid">): string | null {
  if (area.level === "county") return `county:${area.geoid}`;
  return POSTAL[area.geoid] ? `state:${POSTAL[area.geoid]}` : null;
}

async function briefFor(scope: string, name: string): Promise<BriefData> {
  const r = await fetch(`/api/brief?scope=${scope}`);
  if (!r.ok) throw new Error(`brief ${r.status}`);
  const j = await r.json();
  const d = j?.data ?? j;
  return {
    scopeName: d.scopeName ?? name,
    generatedAt: d.generatedAt ?? new Date().toISOString(),
    findings: Array.isArray(d.findings) ? d.findings : [],
  };
}

const gravestFirst = (brief: BriefData) => [...brief.findings].sort((a, b) => SEVERITY[a.severity].order - SEVERITY[b.severity].order);

/** The insights for a report that is copied as text: every one, with what it rests on. */
export function insightsText(brief: BriefData): string {
  const lines = gravestFirst(brief).map((f) => `  ${SEVERITY[f.severity].label}: ${f.sentence}${f.period ? ` (${f.period})` : ""}${f.citation ? ` Basis: ${f.citation}` : ""}`);
  return [`INSIGHTS · ${brief.scopeName} · brief generated ${brief.generatedAt}`, ...(lines.length ? lines : ["  No findings."])].join("\n");
}

/** What the brief says: the gravest first, three to begin with. */
export function Findings({ brief }: { brief: BriefData }) {
  const [all, setAll] = useState(false);
  // The desk workspace draws the report a second time.
  const list = useId();
  const findings = gravestFirst(brief);
  if (!findings.length) return <p className="mt-1 text-[13px] text-muted-foreground">No findings for {brief.scopeName} in the latest brief.</p>;
  return (
    <>
      <ul id={list} className="mt-1.5 space-y-2">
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
        aria-controls={list}
        onClick={() => setAll(!all)}
        className="mt-1.5 flex min-h-11 w-full items-center justify-between rounded-md border border-border px-3 text-[13px] text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {all ? "Fewer insights" : `How they are worked out${findings.length > FIRST ? `, and ${findings.length - FIRST} more` : ""}`}
        <ChevronDown aria-hidden="true" className={`size-4 ${all ? "rotate-180" : ""}`} />
      </button>
    </>
  );
}

/** `asked` counts the presses on Recompute: each one asks again. `onBrief` gets what stands here, for the report's copies. */
export default function Insights({ area, asked = 0, onBrief }: { area: MarketReport["area"]; asked?: number; onBrief: (brief: BriefData | null) => void }) {
  const scope = area && briefScope(area);
  // The brief knows counties and states of the United States only; elsewhere the report starts with its own lines.
  return scope ? <Brief key={`${scope} ${asked}`} scope={scope} name={area.name} onBrief={onBrief} /> : null;
}

function Brief({ scope, name, onBrief }: { scope: string; name: string; onBrief: (brief: BriefData | null) => void }) {
  const [brief, setBrief] = useState<BriefData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // An answer for a place the report has left must not be written over the newer one.
    let stale = false;
    briefFor(scope, name).then(
      (next) => { if (!stale) { setBrief(next); onBrief(next); } },
      () => { if (!stale) setFailed(true); },
    );
    return () => { stale = true; onBrief(null); };
  }, [scope, name, onBrief]);

  return (
    <section aria-label="Insights" className="border-b border-border/60 px-4 py-3">
      <h3 className="hud-label">Insights · {brief?.scopeName ?? name}</h3>
      {brief ? (
        <>
          <Findings brief={brief} />
          <p className="mt-1 text-xs text-muted-foreground">Brief generated {freshness(brief.generatedAt)}</p>
        </>
      ) : (
        <p className="mt-1 text-[13px] text-muted-foreground">{failed ? "Insights did not answer. Recompute asks again." : "Asking for the findings…"}</p>
      )}
    </section>
  );
}
