"use client";
// The way down, and the honest end when there is none.

import { useDropUi } from "@/lib/drop/store";
import { BUTTON, MAIN_BUTTON } from "./bits";

export default function Arriving({ back, skip, retry }: { back: () => void; skip: () => void; retry: () => void }) {
  const { phase, line, progress, failure, lost } = useDropUi();
  if (phase === "failed" || lost) {
    return (
      <div className="absolute inset-0 grid place-items-center p-6">
        <section role="alert" className="hud-panel w-full max-w-md p-5">
          <h1 className="hud-display text-lg font-semibold">The city did not open</h1>
          <p className="mt-2 text-[13px] text-muted-foreground">{lost ? "The browser took the graphics card away from this page." : failure}</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" onClick={retry} className={MAIN_BUTTON}>Try again</button>
            <button type="button" onClick={back} className={BUTTON}>Back to the globe</button>
          </div>
        </section>
      </div>
    );
  }
  const says = phase === "loading" ? "Getting the city ready" : (line ?? "Dropping in");
  const waiting = phase === "dive" && !!line;
  return (
    <section
      aria-label="Drop in"
      className="hud-panel !absolute left-1/2 top-[calc(76px+env(safe-area-inset-top))] w-[min(360px,calc(100vw-24px))] -translate-x-1/2 overflow-hidden"
      // The map's own line grows into this one where the browser fades between pages.
      style={{ viewTransitionName: "line" }}
    >
      <div className="flex min-h-14 items-center justify-between gap-3 py-1.5 pl-4 pr-1.5">
        <p role="status" className="hud-display text-[13px] font-semibold">{says}</p>
        <button type="button" onClick={back} className={`${BUTTON} !border-transparent`}>Back<span className="hud-kbd ml-1 hidden sm:inline" aria-hidden="true">Esc</span></button>
      </div>
      {waiting && <button type="button" onClick={skip} className="block min-h-11 w-full border-t border-border px-4 text-left text-[13px] text-primary hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">Do not wait, land now</button>}
      <span aria-hidden="true" className={`absolute bottom-0 left-0 h-0.5 bg-primary transition-[width] duration-300 ${phase === "dive" ? "opacity-0" : ""}`} style={{ width: `${Math.round(progress * 100)}%` }} />
    </section>
  );
}
