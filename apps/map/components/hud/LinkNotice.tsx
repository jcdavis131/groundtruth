"use client";
// "Link copied" on the screen after Share, on phones too. Where the browser does not allow copying, the link
// itself stands here to be copied by hand.

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useLinkNotice } from "@/lib/globe/share";

export const closeNotice = () => useLinkNotice.setState({ notice: null });

export default function LinkNotice() {
  const notice = useLinkNotice((s) => s.notice);
  useEffect(() => {
    if (!notice || notice.blocked) return;
    const id = setTimeout(closeNotice, 4000);
    return () => clearTimeout(id);
  }, [notice]);

  // The link is there to be copied by hand: it takes the focus, and what had the focus before gets it back.
  const link = useRef<HTMLInputElement>(null);
  const blocked = notice?.blocked;
  useEffect(() => {
    if (!blocked) return;
    const before = document.activeElement as HTMLElement | null;
    // One frame on: from Explore the link comes while that window is still closing.
    const id = requestAnimationFrame(() => link.current?.focus({ preventScroll: true }));
    // First on the page to hear Escape, which leaves one thing at a time (./Cockpit.tsx).
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      closeNotice();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("keydown", onKey, true);
      (before?.isConnected && before !== document.body ? before : document.getElementById("map-tools-trigger"))?.focus({ preventScroll: true });
    };
  }, [blocked]);

  return (
    // The region is always there, so a screen reader hears what comes into it.
    <div role="status" className="pointer-events-none absolute inset-x-0 top-[calc(66px+env(safe-area-inset-top,0px))] z-50 flex justify-center px-3">
      {notice && (
        <div data-hud-occluder className="hud-panel pointer-events-auto flex min-h-11 max-w-full items-center gap-2 px-4 text-[13px] text-foreground">
          {notice.blocked ? (
            <>
              <label className="min-w-0 py-2">
                Your browser did not allow copying. Copy this link:
                <input ref={link} readOnly value={notice.blocked} onFocus={(event) => event.currentTarget.select()} className="mt-1 h-11 w-full rounded-md border border-border bg-background px-3 text-base text-foreground" />
              </label>
              <button type="button" onClick={closeNotice} aria-label="Close" className="-mr-3 grid size-11 shrink-0 place-items-center self-start rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                <X aria-hidden="true" className="size-4" />
              </button>
            </>
          ) : "Link copied. It opens this view with its layers."}
        </div>
      )}
    </div>
  );
}
