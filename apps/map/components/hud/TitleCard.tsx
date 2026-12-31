"use client";
// The first frame is a record, not a loading screen. While Cesium loads, a
// Drafting Board sheet sits centred over the globe and reads top-down like
// the records the Atlas serves: the name in Hanken, the promise in
// Newsreader at reading size, the dated example in Plex Mono under a
// hairline, and only then the boot status as a small mono footnote. The
// copy is server-rendered and readable at first paint; the reveal is a
// short stagger (globals.css tc-1..tc-5, under 700 ms, from a readable
// resting opacity, never from blank) and is off under reduced motion.
// Once the globe is online the sheet holds for a beat and fades; any key,
// tap or wheel skips it at once. It never takes pointer events, so nothing
// underneath is ever blocked. If the globe cannot start (no WebGL, a
// failed module), the sheet stays and says so plainly.

import Link from "next/link";
import { useEffect, useState } from "react";
import { useGlobe } from "@/lib/store/globe";
import { PROMISE, PROOF_LINE } from "@/lib/seo/base";

export const GLOBE_ERROR_EVENT = "atlas:globe-error";

const HOLD_MS = 700;
// Keep in step with the .title-card opacity transition in globals.css.
const FADE_MS = 700;

export default function TitleCard() {
  const ready = useGlobe((s) => s.ready);
  const [state, setState] = useState<"in" | "out" | "gone">("in");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onError = (e: Event) => setError((e as CustomEvent<string>).detail || "The globe could not start.");
    window.addEventListener(GLOBE_ERROR_EVENT, onError);
    return () => window.removeEventListener(GLOBE_ERROR_EVENT, onError);
  }, []);

  // Skip on any input.
  useEffect(() => {
    if (state !== "in" || error) return;
    const skip = () => setState("out");
    for (const ev of ["keydown", "pointerdown", "wheel"]) window.addEventListener(ev, skip, { passive: true });
    return () => {
      for (const ev of ["keydown", "pointerdown", "wheel"]) window.removeEventListener(ev, skip);
    };
  }, [state, error]);

  // Hold, then fade, once the globe is up. Reduced motion skips both.
  useEffect(() => {
    if (!ready || state !== "in") return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const id = window.setTimeout(() => setState(reduced ? "gone" : "out"), reduced ? 0 : HOLD_MS);
    return () => window.clearTimeout(id);
  }, [ready, state]);

  useEffect(() => {
    if (state !== "out") return;
    const id = window.setTimeout(() => setState("gone"), FADE_MS);
    return () => window.clearTimeout(id);
  }, [state]);

  if (state === "gone" && !error) return null;

  return (
    <div className="title-card" data-state={error ? "in" : state} role="status" aria-live="polite">
      <div className="title-card-sheet">
        <div className="tc-1 title-card-name">Embedding Atlas</div>
        <div className="tc-2 title-card-rule-line" aria-hidden />
        <p className="tc-3 title-card-promise">{PROMISE}</p>
        <p className="tc-4 title-card-proof">{PROOF_LINE}</p>
        <div className="tc-5 title-card-status">
          {error ? (
            <>
              <span className="size-1.5 rounded-full bg-alert" aria-hidden />
              <span className="text-alert">Globe offline</span>
            </>
          ) : (
            <>
              <span className={ready ? "hud-lamp" : "hud-lamp hud-lamp-off"} data-tone={ready ? undefined : "amber"} aria-hidden />
              <span>{ready ? "Globe online" : "Acquiring globe"}</span>
            </>
          )}
        </div>
        {error && (
          <p className="title-card-error">
            {error} The globe needs WebGL; try another browser or turn hardware acceleration on. The place, state and metro pages work without it:{" "}
            <Link href="/place" prefetch={false} className="pointer-events-auto text-primary underline underline-offset-4">
              /place
            </Link>
            .
          </p>
        )}
      </div>
    </div>
  );
}
