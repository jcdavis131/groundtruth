"use client";
// Reports: what is known about the place in the middle of the map, then the data that is not about one place.
// Every row opens a panel that exists by itself; the menu only chooses.

import { Popover } from "@base-ui/react/popover";
import { Activity, Bell, CalendarDays, Droplets, FileText, Landmark, Library, MapPin, Sun, Table2, type LucideIcon } from "lucide-react";
import { useState } from "react";
import FadeContent from "@/components/react-bits/FadeContent";
import { useOpenPanels } from "@/lib/mobile/store";
import type { PanelId } from "@/lib/personas/registry";
import { useGlobe } from "@/lib/store/globe";
import { openHere } from "@/lib/whatshere/here";
import { expandSheet, menuItemStyle, menuOffset, sectionStyle, togglePanel, toolbarButtonStyle } from "./MapToolsMenu";

interface Report { id: PanelId; label: string; icon: LucideIcon; sheet: string; about?: string }

/** About the place in the middle of the map. */
const PLACE: Report[] = [
  { id: "market", label: "Market report", icon: Landmark, sheet: "market", about: "Home prices, rents and jobs near the centre" },
  { id: "water", label: "Water report", icon: Droplets, sheet: "water", about: "Rivers, wells and drought near the centre" },
];
const DATA: Report[] = [
  { id: "signals", label: "Signals", icon: Activity, sheet: "indicators" },
  { id: "screen", label: "Screener", icon: Table2, sheet: "screener" },
  { id: "releases", label: "Releases", icon: CalendarDays, sheet: "releases" },
  { id: "watch", label: "Watchlists", icon: Bell, sheet: "watch" },
  { id: "space", label: "Space weather", icon: Sun, sheet: "space" },
];

function Row({ label, icon: Icon, about, pressed, onClick }: { label: string; icon: LucideIcon; about?: string; pressed?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} className={`${menuItemStyle} ${about ? "min-h-[52px]! py-1.5!" : ""}`}>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {about
        ? <span className="min-w-0"><span className="block text-sm font-semibold">{label}</span>{" "}<span className="block text-xs text-muted-foreground">{about}</span></span>
        : label}
    </button>
  );
}

/** What is under the middle of the map. */
export function hereAtCentre(mobile: boolean): void {
  expandSheet(mobile);
  const { lon, lat } = useGlobe.getState().view;
  void openHere(lon, lat);
}

export default function ReportsMenu({ mobile }: { mobile: boolean }) {
  const [open, setOpen] = useState(false);
  const openPanels = useOpenPanels();
  const row = ({ id, sheet, ...words }: Report) => (
    <Row key={id} {...words} pressed={openPanels.includes(sheet)} onClick={() => {
      setOpen(false);
      togglePanel(id, mobile);
    }} />
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {/* The market and the water report give the focus back to this id when they close. */}
      <Popover.Trigger id="map-role-trigger" type="button" className={toolbarButtonStyle(mobile)}>
        <FileText aria-hidden="true" className={mobile ? "size-[17px] shrink-0" : "size-4 shrink-0"} />
        Reports
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          // On a phone it stands where Tools stands, at the right end of the bar.
          anchor={mobile ? () => document.querySelector(".mobile-nav") : undefined}
          align="end" side={mobile ? "top" : "bottom"} sideOffset={mobile ? menuOffset : 8} collisionPadding={12} className="z-50"
        >
          <Popover.Popup
            data-hud-occluder
            className="hud-panel map-tools-menu max-h-[min(74dvh,var(--available-height))] w-[min(368px,calc(100vw-24px))] overflow-y-auto overscroll-contain p-2 outline-none"
          >
            <Popover.Title className="hud-display px-2.5 py-1 text-base font-semibold text-foreground">Reports</Popover.Title>
            <FadeContent>
              <section aria-label="About this place" className="mt-1 grid">
                <Row label="What's here" icon={MapPin} about="Place, ground height and geology at the centre" pressed={openPanels.includes("here")} onClick={() => {
                  setOpen(false);
                  hereAtCentre(mobile);
                }} />
                {PLACE.map(row)}
              </section>
              <section aria-label="More data" className={`${sectionStyle} border-t border-border pt-1`}>
                {DATA.map(row)}
                <a href="/catalog" className={menuItemStyle}><Library aria-hidden="true" className="size-4 shrink-0" />Catalogue</a>
              </section>
            </FadeContent>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
