"use client";
// Phone bottom sheet. Every open panel renders inside it, stacked, in one
// scroll container. Three heights: peek (the header row and the first line of
// the top panel, so the globe stays in view while a construct is framed),
// half, and tall. The handle row drags: the sheet follows the finger and
// snaps to the nearest height on release; dragged well below peek it closes
// everything. A tap toggles half and tall; the X closes everything. Panels
// keep their own markup; app/globals.css relaxes their desktop widths and
// inner max-heights under `.mobile-sheet`.

import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { closeAllPanels, sheetStops, snapSheet, useMobile, useOpenPanels, type SheetHeight } from "@/lib/mobile/store";
import StartHere from "./StartHere";

const TITLES: Record<string, string> = {
  "live-world": "Live world",
  fieldtrip: "Field trip",
  layers: "Layers",
  strata: "Strata",
  water: "Water report",
  market: "Market report",
  indicators: "Signals",
  releases: "Releases",
  watch: "Watchlist",
  screener: "Screener",
  info: "Selected",
  space: "Space weather",
  measure: "Measure",
  area: "Area",
  here: "What's here",
  insights: "Insights",
  command: "Command",
  fisherman: "Fish",
};

function pixels(value: string): number {
  return Number.parseFloat(value) || 0;
}

/** The stack is a bounded flex column. Its in-flow siblings keep their full height as the sheet shrinks. */
function sheetRoom(element: HTMLElement | null): number | undefined {
  const stack = element?.parentElement;
  if (!stack?.classList.contains("mobile-stack")) return undefined;

  const { paddingTop, paddingBottom, rowGap } = getComputedStyle(stack);
  let occupied = pixels(paddingTop) + pixels(paddingBottom);
  for (const sibling of stack.children) {
    if (sibling === element || sibling.getClientRects().length === 0) continue;
    const { position, marginTop, marginBottom } = getComputedStyle(sibling);
    if (position === "absolute" || position === "fixed") continue;
    occupied += sibling.getBoundingClientRect().height + pixels(marginTop) + pixels(marginBottom) + pixels(rowGap);
  }
  return Math.max(0, stack.clientHeight - occupied);
}

interface SheetDrag {
  id: number;
  startY: number;
  startHeight: number;
  viewportHeight: number;
  availableHeight: number;
  preferred: SheetHeight;
  moved: boolean;
}

export default function MobileSheet({ children }: { children: ReactNode }) {
  const open = useOpenPanels();
  const sheet = useMobile((s) => s.sheet);
  const toggleSheet = useMobile((s) => s.toggleSheet);
  const setSheet = useMobile((s) => s.setSheet);
  const ref = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const drag = useRef<SheetDrag | null>(null);
  const [dragH, setDragH] = useState<number | null>(null);
  // A drag ends with a click on the handle button; that click is not a tap.
  const dragged = useRef(false);
  const visible = open.length > 0;

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!visible || !body) return;
    const peeking = sheet === "peek";
    if (peeking && body.contains(document.activeElement)) handleRef.current?.focus({ preventScroll: true });
    body.inert = peeking;
  }, [sheet, visible]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const viewportHeight = window.innerHeight;
    const availableHeight = sheetRoom(ref.current) ?? sheetStops(viewportHeight).tall;
    const startHeight = ref.current?.getBoundingClientRect().height ?? sheetStops(viewportHeight, availableHeight)[sheet];
    drag.current = { id: e.pointerId, startY: e.clientY, startHeight, viewportHeight, availableHeight, preferred: sheet, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dy) < 6) return;
    if (!d.moved) {
      d.moved = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    const minHeight = Math.min(56, d.availableHeight);
    setDragH(Math.max(minHeight, Math.min(d.availableHeight, d.startHeight - dy)));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragH(null);
    if (!d.moved) return;
    dragged.current = true;
    setTimeout(() => (dragged.current = false), 0);
    const next = snapSheet(d.startHeight - (e.clientY - d.startY), d.viewportHeight, d);
    if (next) setSheet(next);
    else closeAllPanels();
  };
  if (!visible) return null;
  return (
    <section
      ref={ref}
      data-hud-occluder
      className={`mobile-sheet pointer-events-auto flex min-h-0 flex-col mobile-sheet-${sheet} ${dragH != null ? "mobile-sheet-dragging" : ""}`}
      style={dragH != null ? { maxHeight: dragH, height: dragH } : undefined}
      aria-label="Open panels"
    >
      <div
        className="hud-panel flex touch-none items-center gap-2 px-2 py-1"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          drag.current = null;
          setDragH(null);
        }}
      >
        <button
          id="mobile-panel-toggle"
          ref={handleRef}
          type="button"
          onClick={() => {
            if (dragged.current) return;
            if (sheet === "peek") setSheet("half");
            else toggleSheet();
          }}
          className="flex h-10 min-w-0 flex-1 items-center justify-center gap-2 text-[11px] text-muted-foreground"
          aria-label={sheet === "tall" ? "Shrink panel" : "Expand panel"}
        >
          <span className="mobile-sheet-grip" aria-hidden />
          {sheet === "tall" ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
          <span className="truncate">{open.map((id) => TITLES[id] ?? id).join(" · ")}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            document.getElementById("map-layers-trigger")?.focus();
            closeAllPanels();
          }}
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Close all panels"
        >
          <X className="size-4" />
        </button>
      </div>
      {/* A compact guide stays reachable above the requested panel. */}
      <div ref={bodyRef} className="mobile-sheet-body flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pt-2">
        <StartHere collapsible />
        {children}
      </div>
    </section>
  );
}
