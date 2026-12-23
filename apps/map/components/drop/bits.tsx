"use client";
// The few shapes the city page is made of, in the site's own style.

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
export const BUTTON = `inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-border px-4 text-[13px] font-medium text-foreground hover:bg-accent disabled:opacity-50 ${FOCUS}`;
export const MAIN_BUTTON = `inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-primary bg-primary px-4 text-[13px] font-medium text-primary-foreground hover:bg-primary/90 ${FOCUS}`;

export function Key({ children }: { children: ReactNode }) {
  return <kbd className="hud-kbd inline-block min-w-4 bg-background/60 text-center !text-[11px] leading-4">{children}</kbd>;
}

/** A panel beside the city, not over it: the game goes on, and closing it gives the keys back. */
export function Sheet({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    // The first field if there is one, else the panel itself, so that the keyboard is where the eye is.
    const first = box.current?.querySelector<HTMLElement>("[data-first]");
    (first ?? box.current)?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      ref={box}
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      className={`hud-panel pointer-events-auto !absolute z-30 flex flex-col outline-none inset-x-2 bottom-2 max-h-[72dvh] sm:inset-x-auto sm:bottom-auto sm:right-3 sm:top-[68px] sm:max-h-[calc(100dvh-140px)] ${wide ? "sm:w-[min(560px,calc(100vw-24px))]" : "sm:w-[360px]"}`}
    >
      <header className="flex items-center justify-between border-b border-border pl-4 pr-1">
        <h2 className="hud-display text-[14px] font-semibold">{title}</h2>
        <button type="button" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`} className={`grid size-11 place-items-center text-muted-foreground hover:text-foreground ${FOCUS}`}>
          <X className="size-4" aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
    </section>
  );
}
