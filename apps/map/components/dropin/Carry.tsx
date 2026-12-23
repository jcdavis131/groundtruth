"use client";
// Carries the map's last picture over into the city page: the browser keeps it on the screen (a
// cross-document view transition; nothing is stored), gliding on slowly, until the city has drawn the
// same view, and then the city comes up through it. There is no white page and no loading screen in
// between. A browser without such transitions, or a visitor who opens the link itself, sees the page
// as it is.

import { useEffect } from "react";
import { useDropUi, type DropUi } from "@/lib/drop/store";
import { LAST_FALL } from "@/lib/dropin/path";

/** Past this the page shows itself as it is: it can say better than a picture what is missing. */
const PATIENCE_MS = 7000;
/** The engine says it goes on falling once the square under the camera is there; its canvas needs a moment to come up. */
const SETTLE_MS = 450;
const READY = "data-city";
const NAME = "drop-in-carry";

// The old picture lies over the new page until then. While it does, it grows as if the camera were
// still falling, ever slower: a narrower field of view is all that this is.
const GLIDE = Math.exp(LAST_FALL * 0.35).toFixed(3);
const CSS = `
@view-transition { navigation: auto }
::view-transition { pointer-events: none }
::view-transition-image-pair(root) { animation: carry-glide 5s cubic-bezier(0, .55, .3, 1) both }
::view-transition-old(root), ::view-transition-new(root) { mix-blend-mode: normal; animation: carry-hold ${PATIENCE_MS + 1500}ms both }
::view-transition-new(root) { opacity: 0 }
html[${READY}]::view-transition-new(root) { animation: carry-in .7s ease-in-out both }
html[${READY}]::view-transition-old(root) { animation-duration: .8s }
html[${READY}]::view-transition-image-pair(root) { animation: carry-land .9s ease-out both }
@keyframes carry-glide { to { transform: scale(${GLIDE}) } }
@keyframes carry-land { from { transform: var(--carry, none) } to { transform: none } }
@keyframes carry-hold { from { visibility: visible } to { visibility: visible } }
@keyframes carry-in { from { opacity: 0 } to { opacity: 1 } }
@media (prefers-reduced-motion: reduce) { ::view-transition-image-pair(root) { animation: none } }
`;

/** Is there something to see: the city moving, the city itself, or word that there is none? */
export const cityShows = ({ phase, line, lost }: Pick<DropUi, "phase" | "line" | "lost">) =>
  lost || phase === "play" || phase === "failed" || (phase === "dive" && line === null);

export default function Carry() {
  useEffect(() => {
    const root = document.documentElement;
    const show = () => {
      // From where the glide is by now, back to the city's own camera while it comes up.
      root.style.setProperty("--carry", getComputedStyle(root, "::view-transition-image-pair(root)").transform || "none");
      root.setAttribute(READY, "");
      // This was for the way in only. Left on, the way back would begin a fade that the map does not share.
      const { sheet } = document.querySelector<HTMLStyleElement>(`style[data-href="${NAME}"]`) ?? {};
      if (sheet?.cssRules[0]?.cssText.startsWith("@view-transition")) sheet.deleteRule(0);
    };
    let soon: ReturnType<typeof setTimeout> | undefined;
    const look = (s: DropUi) => {
      if (!cityShows(s)) {
        clearTimeout(soon);
        soon = undefined;
      } else soon ??= setTimeout(show, SETTLE_MS);
    };
    let off = () => {};
    let late: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      off = useDropUi.subscribe(look);
      late = setTimeout(show, PATIENCE_MS);
      look(useDropUi.getState());
    };
    // Opened ahead, out of sight, nothing is drawn yet and nobody waits: the clock starts when it is shown.
    if ((document as { prerendering?: boolean }).prerendering) document.addEventListener("prerenderingchange", arm, { once: true });
    else arm();
    return () => {
      document.removeEventListener("prerenderingchange", arm);
      off();
      clearTimeout(soon);
      clearTimeout(late);
      root.removeAttribute(READY);
    };
  }, []);
  return <style href={NAME} precedence="low">{CSS}</style>;
}
