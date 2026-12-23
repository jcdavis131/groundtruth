"use client";

import { Popover } from "@base-ui/react/popover";
import { Activity, Bell, CalendarDays, ChevronDown, CircleStop, Compass, Crosshair, Droplets, Ellipsis, Gamepad2, Home, Landmark, Layers, Layers3, Link2, Moon, Ruler, Settings2, Sparkles, Sun, Table2, Zap, type LucideIcon } from "lucide-react";
import { useRef, useState, type ButtonHTMLAttributes } from "react";
import DropInButton from "@/components/dropin/DropInButton";
import PlayToggles from "@/components/play/PlayToggles";
import FadeContent from "@/components/react-bits/FadeContent";
import { homeView } from "@/lib/globe/camera";
import { setMeasureMode } from "@/lib/globe/measure";
import { useTeleport } from "@/lib/live/teleportStore";
import { closeAllPanels, useMobile, useOpenPanels } from "@/lib/mobile/store";
import { isPanelOpen, setPanel } from "@/lib/personas/actions";
import { GUIDE_BY_ID } from "@/lib/personas/guides";
import { PERSONA_BY_ID, type PanelId, type PersonaId } from "@/lib/personas/registry";
import { useLens } from "@/lib/personas/store";
import { usePlay } from "@/lib/play/store";
import { useGlobe } from "@/lib/store/globe";
import { useDrive } from "@/lib/store/drive";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { closeLiveWorld, startLiveWorld } from "@/lib/liveWorld/actions";
import { useDesk } from "@/lib/desk/store";
import { useAscend } from "@/lib/fabric/strataClient";
import AboutButton from "./AboutDialog";
import DeskToggle from "./DeskToggle";
import { CatalogLink } from "./FrontDoor";
import { applyTheme, currentTheme } from "./ThemeToggle";
import VoiceControl from "./VoiceControl";

const PANELS = {
  strata: { label: "Boundary stack", short: "Boundaries", icon: Layers3, sheet: "strata" },
  water: { label: "Water report", short: "Water", icon: Droplets, sheet: "water" },
  market: { label: "Market report", short: "Market", icon: Landmark, sheet: "market" },
  signals: { label: "Signals", short: "Signals", icon: Activity, sheet: "indicators" },
  screen: { label: "Screener", short: "Screen", icon: Table2, sheet: "screener" },
  releases: { label: "Releases", short: "Releases", icon: CalendarDays, sheet: "releases" },
  watch: { label: "Watchlists", short: "Watch", icon: Bell, sheet: "watch" },
  space: { label: "Space weather", short: "Space", icon: Sun, sheet: "space" },
} satisfies Partial<Record<PanelId, { label: string; short: string; icon: LucideIcon; sheet: string }>>;

type ReportId = keyof typeof PANELS;
const REPORTS = Object.keys(PANELS) as ReportId[];
const focusStyle = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const menuItemStyle = `inline-flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2.5 py-1 text-left text-[13px] leading-tight text-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-primary ${focusStyle}`;

function isReport(id: PanelId): id is ReportId {
  return id in PANELS;
}

export function primaryPanelFor(personaId: PersonaId | null): ReportId {
  const id = personaId ?? "explorer";
  for (const { action } of GUIDE_BY_ID[id].steps) {
    if ("panel" in action && isReport(action.panel)) return action.panel;
  }
  return PERSONA_BY_ID[id].nav.find(isReport) ?? "water";
}

function expandSheet(mobile: boolean) {
  const state = useMobile.getState();
  if (mobile && state.sheet === "peek") state.setSheet("half");
}

function toggleReport(id: ReportId, mobile: boolean) {
  const show = !isPanelOpen(id);
  if (show) expandSheet(mobile);
  setPanel(id, show);
}

export function toggleMapMeasure(mobile: boolean) {
  const measuring = useGlobe.getState().measure.mode !== "off";
  if (!measuring) {
    expandSheet(mobile);
    usePlay.getState().setMode("off");
  }
  // Leave the saved shape and readout visible when standing down.
  setMeasureMode(measuring ? "off" : "distance");
}

function toolbarButtonStyle(mobile: boolean) {
  return `relative flex min-w-0 items-center justify-center gap-1 rounded-md font-medium text-foreground transition-colors hover:bg-accent aria-expanded:bg-accent aria-expanded:text-primary aria-pressed:bg-accent aria-pressed:text-primary motion-reduce:transition-none ${focusStyle} ${mobile ? "min-h-[50px] flex-col px-1 text-xs" : "min-h-11 shrink-0 px-2 text-[13px] xl:gap-1.5 xl:px-3"}`;
}

export function MapAction({ mobile, icon: Icon, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { mobile: boolean; icon: LucideIcon }) {
  return (
    <button type="button" {...props} className={toolbarButtonStyle(mobile)}>
      <Icon aria-hidden="true" className={mobile ? "size-[17px] shrink-0" : "size-4 shrink-0"} />
      {children}
    </button>
  );
}

export function MapBrand() {
  const ready = useGlobe((state) => state.ready);
  const personaId = useLens((state) => state.personaId);
  const setPickerOpen = useLens((state) => state.setPickerOpen);
  const persona = personaId ? PERSONA_BY_ID[personaId] : null;

  return (
    <h1 className="min-w-0 shrink-0">
      <button
        id="professional-lens-trigger"
        type="button"
        aria-haspopup="dialog"
        aria-label={persona ? `arxiviq. Current field: ${persona.title}. Change field` : "arxiviq. Choose a field"}
        title="Choose your field or resume your walkthrough"
        onClick={(event) => {
          event.currentTarget.focus();
          setPickerOpen(true);
        }}
        className={`flex h-11 max-w-[112px] items-center gap-2 rounded-md px-1.5 text-left hover:bg-accent sm:max-w-[146px] lg:px-2 ${focusStyle}`}
      >
        <span className={ready ? "hud-lamp shrink-0" : "hud-lamp hud-lamp-off shrink-0"} role="img" aria-label={ready ? "Globe online" : "Globe starting"} />
        <span className="min-w-0 leading-none">
          <span className="hud-display block text-base font-semibold text-foreground">arxiviq</span>
          <span className="mt-1 flex items-center gap-0.5 text-xs font-medium text-muted-foreground">
            <span className="truncate">{persona?.title ?? "Choose a field"}</span>
            <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
          </span>
        </span>
      </button>
    </h1>
  );
}

export function SiteModeChoice({ compact = false }: { compact?: boolean }) {
  const item = `inline-flex min-h-11 items-center justify-center gap-1 rounded-md font-medium ${focusStyle} ${compact ? "px-2 text-xs" : "px-2.5 text-[13px]"}`;
  return (
    <nav aria-label="Explore or play" className="flex shrink-0 items-center rounded-lg border border-border bg-background/55 p-0.5">
      {compact ? (
        <span className="sr-only" aria-current="page">Explore</span>
      ) : (
        <button type="button" aria-current="page" aria-haspopup="dialog"
          className={`${item} bg-accent text-primary`}
          onClick={(event) => {
            event.currentTarget.focus();
            setPanel("explore", true);
          }}
        >
          <Compass aria-hidden="true" className="size-4 shrink-0" />
          Explore
        </button>
      )}
      <button type="button" aria-label="Play: drive on the globe here" title="Drive on the globe here (practice course in Tools)"
        className={`${item} hud-btn--primary min-w-11`}
        onClick={() => useDrive.getState().start()}>
        {!compact && <Gamepad2 aria-hidden="true" className="size-4 shrink-0" />}
        Play
      </button>
    </nav>
  );
}

export function MapLayersButton({ mobile }: { mobile: boolean }) {
  const open = useMobile((state) => state.layersOpen);
  return (
    <MapAction
      mobile={mobile}
      icon={Layers}
      id="map-layers-trigger"
      aria-expanded={open}
      aria-controls={open ? "hud-layers" : undefined}
      onClick={() => {
        if (!open) expandSheet(mobile);
        setPanel("layers", !open);
      }}
    >
      Layers
    </MapAction>
  );
}

export function MapRoleButton({ mobile }: { mobile: boolean }) {
  const personaId = useLens((state) => state.personaId);
  const openPanels = useOpenPanels();
  const id = primaryPanelFor(personaId);
  const panel = PANELS[id];
  return (
    <MapAction id="map-role-trigger" mobile={mobile} icon={panel.icon} title={panel.label} aria-pressed={openPanels.includes(panel.sheet)} onClick={() => toggleReport(id, mobile)}>
      {panel.short}
    </MapAction>
  );
}

export function MapExploreButton({ mobile }: { mobile: boolean }) {
  return (
    <MapAction
      mobile={mobile}
      icon={Compass}
      aria-haspopup="dialog"
      onClick={(event) => {
        event.currentTarget.focus();
        setPanel("explore", true);
      }}
    >
      Explore
    </MapAction>
  );
}

function ToolItem({ icon: Icon, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon }) {
  return (
    <button type="button" {...props} className={menuItemStyle}>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {children}
    </button>
  );
}

export default function MapToolsMenu({ mobile }: { mobile: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const transfersFocus = useRef(false);
  const openPanels = useOpenPanels();
  const measuring = useGlobe((state) => state.measure.mode !== "off");
  const insights = useGlobe((state) => state.insightsOpen);
  const teleporting = useTeleport((state) => state.active);
  const worldOpen = useLiveWorldSession((state) => state.open);

  function run(action: () => void) {
    setOpen(false);
    action();
  }

  function dismissForDialog() {
    transfersFocus.current = true;
    // The dialog captures the stable Tools trigger for its eventual return.
    trigger.current?.focus();
    setOpen(false);
  }

  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      if (next) transfersFocus.current = false;
      setOpen(next);
    }}>
      <Popover.Trigger id="map-tools-trigger" ref={trigger} type="button" className={toolbarButtonStyle(mobile)}>
        <Ellipsis aria-hidden="true" className={mobile ? "size-[17px] shrink-0" : "size-4 shrink-0"} />
        Tools
      </Popover.Trigger>
      {/* Keep voice sessions and keyboard shortcuts mounted when the menu closes. */}
      <Popover.Portal keepMounted>
        <Popover.Positioner align="end" side={mobile ? "top" : "bottom"} sideOffset={8} collisionPadding={12} className="z-50">
          <Popover.Popup
            data-hud-occluder
            finalFocus={() => !transfersFocus.current}
            className="hud-panel map-tools-menu max-h-[min(74dvh,var(--available-height))] w-[min(368px,calc(100vw-24px))] overflow-y-auto overscroll-contain p-2 outline-none"
          >
            <Popover.Title className="hud-display px-2.5 py-1 text-base font-semibold text-foreground">Map tools</Popover.Title>
            <FadeContent>
              <section aria-label="Reports and analysis" className="mt-1 grid grid-cols-2 gap-x-1">
                {REPORTS.map((id) => {
                  const panel = PANELS[id];
                  return <ToolItem key={id} icon={panel.icon} aria-pressed={openPanels.includes(panel.sheet)} onClick={() => run(() => toggleReport(id, mobile))}>{panel.label}</ToolItem>;
                })}
                <ToolItem icon={Sparkles} aria-pressed={insights} onClick={() => run(() => {
                  if (!insights) expandSheet(mobile);
                  useGlobe.getState().setInsightsOpen(!insights);
                })}>Insights</ToolItem>
                <ToolItem icon={Ruler} aria-pressed={measuring} onClick={() => run(() => toggleMapMeasure(mobile))}>Measure</ToolItem>
              </section>
              <section aria-label="Map controls and play modes" className="mt-1 grid grid-cols-2 gap-x-1 border-t border-border pt-1">
                <DropInButton className={menuItemStyle} onSelect={() => {
                  // The drop-in bar takes the focus.
                  transfersFocus.current = true;
                  setOpen(false);
                }} />
                <ToolItem id="map-live-world-trigger" icon={Gamepad2} aria-pressed={worldOpen} onClick={() => {
                  transfersFocus.current = true;
                  run(() => {
                    if (worldOpen) closeLiveWorld();
                    else {
                      closeAllPanels();
                      useDesk.getState().setMode("hud");
                      useAscend.getState().stop();
                      expandSheet(mobile);
                      void startLiveWorld();
                    }
                  });
                }}>{worldOpen ? "Exit live world" : "Enter live world"}</ToolItem>
                <a href="/practice/index.html#play" className={menuItemStyle}><Gamepad2 aria-hidden="true" className="size-4 shrink-0" />Practice course</a>
                <ToolItem icon={Home} onClick={() => run(homeView)}>Home view</ToolItem>
                <ToolItem icon={Crosshair} onClick={() => run(() => useGlobe.getState().select(null))}>Clear selection</ToolItem>
                <ToolItem icon={Zap} onClick={() => run(() => {
                  const state = useTeleport.getState();
                  if (state.active) state.next();
                  else void state.start();
                })}>{teleporting ? "Next teleport stop" : "Start teleporting"}</ToolItem>
                {teleporting && <ToolItem icon={CircleStop} onClick={() => run(() => useTeleport.getState().stop())}>Stop teleporting</ToolItem>}
                <PlayToggles menuItemClassName={menuItemStyle} onSelect={() => {
                  if (usePlay.getState().mode !== "off") expandSheet(mobile);
                  setOpen(false);
                }} />
                {mobile && <ToolItem icon={Link2} onClick={() => run(() => setPanel("share", true))}>Share map</ToolItem>}
              </section>
              <section aria-label="Workspace and resources" className="mt-1 grid grid-cols-2 gap-x-1 border-t border-border pt-1">
                <VoiceControl menuItemClassName={menuItemStyle} />
                {!mobile && <DeskToggle menuItemClassName={menuItemStyle} onSelect={() => setOpen(false)} />}
                <ToolItem icon={Moon} onClick={() => applyTheme(currentTheme() === "dark" ? "light" : "dark")}>Toggle theme</ToolItem>
                <ToolItem icon={Settings2} aria-haspopup="dialog" onClick={() => {
                  dismissForDialog();
                  useGlobe.getState().setSettingsOpen(true);
                }}>Settings and keys</ToolItem>
                <CatalogLink className="min-h-11 rounded-md px-2.5 text-[13px] hover:bg-accent" />
                <AboutButton compact onOpen={dismissForDialog} finalFocus={() => trigger.current ?? true} />
                {mobile && <p className="col-span-2 px-2.5 pb-1 pt-2 text-xs text-muted-foreground">Desk workspace is available on desktop.</p>}
              </section>
            </FadeContent>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
