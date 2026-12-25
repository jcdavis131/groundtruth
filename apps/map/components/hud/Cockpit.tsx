"use client";
// Full-screen cockpit: the globe underneath, HUD chrome on top.

import dynamic from "next/dynamic";
import { useEffect, type ReactNode } from "react";
import LayerHost from "@/components/globe/LayerHost";
import DriveMode from "@/components/globe/DriveMode";
import CityButton from "@/components/dropin/CityButton";
import DropIn from "@/components/dropin/DropIn";
import Santa from "@/components/santa/Santa";
import { closeSanta } from "@/lib/santa/close";
import { useSanta } from "@/lib/santa/store";
import { cancelDropIn, dropInBusy } from "@/lib/dropin/actions";
import { useDrive } from "@/lib/store/drive";
import HudFrame from "./HudFrame";
import TopBar from "./TopBar";
import LayerPanel from "./LayerPanel";
import InfoPanel from "./InfoPanel";
import WaterReportPanel from "./WaterReportPanel";
import MarketReportPanel from "./MarketReportPanel";
import SpaceWeatherPanel from "./SpaceWeatherPanel";
import MeasurePanel from "./MeasurePanel";
import AreaPanel from "./AreaPanel";
import WhatsHerePanel from "./WhatsHerePanel";
import AskJevOverlay from "./AskJevOverlay";
import IndicatorsPanel from "./IndicatorsPanel";
import ReleasesPanel from "./ReleasesPanel";
import WatchlistPanel from "./WatchlistPanel";
import ScreenerPanel from "./ScreenerPanel";
import DeskLayout from "./DeskLayout";
import MobileTopBar from "./MobileTopBar";
import MobileNav from "./MobileNav";
import MobileSheet from "./MobileSheet";
import LinkNotice from "./LinkNotice";
import PersonaPicker from "./PersonaPicker";
import StartHere from "./StartHere";
import BusinessDialog from "@/components/professionals/BusinessDialog";
import { useIsMobile } from "@/lib/hooks/useIsMobile";
import { useMobile } from "@/lib/mobile/store";
import ExploreDialog from "./ExploreDialog";
import TourCaption from "./TourCaption";
import TeleportCaption from "./TeleportCaption";
import StrataRail from "./StrataRail";
import AscendCaption from "./AscendCaption";
import { useStrata } from "@/lib/fabric/strataStore";
import { applyShare, parseShare, startUrlSync } from "@/lib/globe/share";
import Timeline from "./Timeline";
import VoiceControl from "./VoiceControl";
import TimeMachineTicker from "@/components/globe/TimeMachineTicker";
import SettingsDialog from "./SettingsDialog";
import SearchCommand from "./SearchCommand";
import TitleCard from "./TitleCard";
import { FieldLegendHud } from "./FieldLegendLive";
import { useGlobe } from "@/lib/store/globe";
import { LAYERS } from "@/lib/layers";
import { expandPerfLink } from "@/lib/perf/link";
import PerfOverlay from "./PerfOverlay";
import FieldTripPanel from "@/components/fieldtrip/FieldTripPanel";
import FieldTripScene from "@/components/fieldtrip/FieldTripScene";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { closeFieldTrip } from "@/lib/fieldtrip/actions";
import LiveWorldPanel from "@/components/live-world/LiveWorldPanel";
import LiveWorldScene from "@/components/live-world/LiveWorldScene";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { useTeleport } from "@/lib/live/teleportStore";
import { useAscend } from "@/lib/fabric/strataClient";
import { PANE_MAX_FRACTION, useDesk } from "@/lib/desk/store";
import { closeVoice } from "@/lib/voice/session";

const CesiumGlobe = dynamic(() => import("@/components/globe/CesiumGlobe"), {
  ssr: false,
  // The title card (below) is the loading frame; this just holds the black.
  loading: () => <div className="absolute inset-0 bg-background" />,
});

export default function Cockpit({ initialMobile = false }: { initialMobile?: boolean } = {}) {
  const mobile = useIsMobile(initialMobile);
  const layersOpen = useMobile((s) => s.layersOpen);
  const driveActive = useDrive((s) => s.active);
  const santaOpen = useSanta((s) => s.open);
  const setLayer = useGlobe((s) => s.setLayer);
  const setSearchOpen = useGlobe((s) => s.setSearchOpen);
  const setSettingsOpen = useGlobe((s) => s.setSettingsOpen);
  const ready = useGlobe((s) => s.ready);
  const embed = useGlobe((s) => s.embed);

  // The microphone never outlives the map. Turning a tablet changes the voice bar, not the talk.
  useEffect(() => closeVoice, []);

  // Default layers on at first boot, unless the link names its own set.
  useEffect(() => {
    // ?perf=1&view=<name> with no camera or layers of its own: spell the view out first.
    expandPerfLink();
    const share = parseShare(window.location.search);
    if (share.embed) useGlobe.getState().setEmbed(true);
    // Anchor the constructs stack before its layer first asks for it.
    if (share.pin) useStrata.getState().setPin(share.pin);
    if (share.layers) {
      for (const l of LAYERS) setLayer(l.id, share.layers.includes(l.id));
    } else {
      for (const l of LAYERS) if (l.defaultEnabled) setLayer(l.id, true);
    }
  }, [setLayer]);

  // Once the globe is up: apply the rest of the link (clock, report,
  // selection; the camera already flew there in CesiumGlobe's opening move)
  // and start mirroring the cockpit back into the address bar.
  useEffect(() => {
    if (!ready) return;
    const share = parseShare(window.location.search);
    applyShare(share, { fly: false });
    // The field picker never auto-opens: on a first visit it covered the
    // primary search input (dogfood 2026-12-23, 24/30 typed searches dead).
    // It is in Explore.
    const stopSync = startUrlSync();
    return () => {
      stopSync();
    };
  }, [ready]);

  // Console API for inspection: window.atlas.{globe,settings,run,say,flyTo,layers,features}
  // (also exposed as window.gev, the old name).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [{ runCommand, COMMANDS }, { parseIntent }, camera, registry, { useSettings }, cesium, { PRESETS }, exportsMod, share] =
        await Promise.all([
          import("@/lib/voice/commands"),
          import("@/lib/voice/intent"),
          import("@/lib/globe/camera"),
          import("@/lib/globe/registry"),
          import("@/lib/store/settings"),
          import("@/lib/globe/cesium"),
          import("@/lib/explore/presets"),
          import("@/lib/explore/export"),
          import("@/lib/globe/share"),
        ]);
      if (cancelled) return;
      const api = {
        globe: useGlobe,
        settings: useSettings,
        viewer: cesium.getViewer,
        layers: LAYERS,
        commands: COMMANDS.map((c) => c.name),
        run: runCommand,
        say: (text: string) => {
          const i = parseIntent(text);
          return i ? runCommand(i.command, i.args) : Promise.resolve("no intent parsed");
        },
        flyTo: camera.flyTo,
        features: registry.allFeatures,
        presets: PRESETS,
        exports: { gaugesCsv: exportsMod.gaugesCsv, chipsGeoJson: exportsMod.chipsGeoJson, areasCsv: exportsMod.areasCsv, tradeCsv: exportsMod.tradeCsv },
        shareUrl: share.shareUrl,
        applyShare: share.applyShare,
      };
      const w = window as unknown as { atlas: unknown; gev: unknown };
      w.atlas = api;
      // `gev` is the old name of this console API, kept so existing snippets
      // and bookmarklets keep working.
      w.gev = api;
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Camera-driven experiences yield as soon as another mode takes ownership.
  useEffect(() => {
    const leaveWorld = () => {
      if (useLiveWorldSession.getState().open) useLiveWorldSession.getState().close();
    };
    const unsubscribes = [
      useFieldTrip.subscribe((s) => { if (s.open) leaveWorld(); }),
      useTeleport.subscribe((s) => { if (s.active) leaveWorld(); }),
      useAscend.subscribe((s) => { if (s.active) leaveWorld(); }),
      useDesk.subscribe((s) => { if (s.mode === "desk") leaveWorld(); }),
      // Behind Santa and the Hudson drive nobody sees that the microphone is open.
      useSanta.subscribe((s) => { if (s.open) closeVoice(); }),
      useDrive.subscribe((s) => { if (s.active) closeVoice(); }),
      useGlobe.subscribe((s) => {
        if (s.tour.active || s.measure.mode !== "off" || s.embed || s.clock.timeMachine) leaveWorld();
      }),
    ];
    return () => { for (const unsubscribe of unsubscribes) unsubscribe(); };
  }, []);

  // Keyboard: ⌘K / Ctrl+K search, comma settings, Escape leaves a mode, then deselects.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      } else if (!typing && e.key === ",") {
        setSettingsOpen(true);
      } else if (e.key === "Escape") {
        // Live world's own keyboard handler pauses it. Its explicit Exit button closes it.
        if (useLiveWorldSession.getState().open) return;
        const st = useGlobe.getState();
        // First Escape leaves drop-in or a field trip; then a measure tool (the shape
        // stays); the next one deselects.
        if (useSanta.getState().open) closeSanta();
        else if (dropInBusy()) cancelDropIn();
        else if (useFieldTrip.getState().open) closeFieldTrip();
        else if (st.measure.mode !== "off") st.setMeasure({ mode: "off" });
        else st.select(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSearchOpen, setSettingsOpen]);

  return (
    <main className="relative h-full w-full select-none overflow-hidden bg-background">
      {!embed && (
        <a
          href="#hud-layers"
          onClick={(event) => {
            event.preventDefault();
            if (mobile) useMobile.getState().setSheet("tall");
            useMobile.getState().setLayersOpen(true);
            // Wait for the panel to mount, or for a peek sheet to lose inert.
            requestAnimationFrame(() => document.getElementById("hud-layers")?.focus());
          }}
          className="sr-only focus:not-sr-only focus:absolute focus:left-1/2 focus:top-16 focus:z-50 focus:-translate-x-1/2 focus:bg-popover focus:px-3 focus:py-2 focus:text-[11px] focus:text-foreground"
        >
          Skip to the layer controls
        </a>
      )}
      <CesiumGlobe />
      <LayerHost />
      <FieldTripScene />
      <LiveWorldScene />
      <TimeMachineTicker />
      <PerfOverlay />
      <DriveMode />
      {!embed && <Santa />}
      <div aria-hidden={driveActive || undefined} inert={santaOpen}
        className={driveActive || santaOpen ? "pointer-events-none absolute inset-0 z-30 opacity-0" : "contents"}>
      <HudFrame />
      {!embed && <TitleCard />}
      {!embed && <LinkNotice />}
      {embed ? (
        <EmbedBadge />
      ) : mobile ? (
        <>
          <MobileTopBar />
          {/* Bottom stack: Drop in, sheet with every open panel, the clock and the voice bar when they are open, nav strip. Nothing overlaps. */}
          <div
            data-hud-occluder
            className="mobile-stack pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col gap-2 px-2"
            style={{ paddingBottom: "max(8px, env(safe-area-inset-bottom))" }}
          >
            <DropIn mobile />
            <CityButton mobile />
            <MobileSheet>
              <LiveWorldPanel />
              <FieldTripPanel />
              {layersOpen && <LayerPanel embedded />}
              <StrataRail />
              <MeasurePanel />
              <AreaPanel />
              <WhatsHerePanel />
              <AskJevOverlay />
              <WaterReportPanel />
              <MarketReportPanel />
              <SpaceWeatherPanel />
              <IndicatorsPanel />
              <ReleasesPanel />
              <WatchlistPanel />
              <ScreenerPanel />
              <InfoPanel />
            </MobileSheet>
            <Timeline compact />
            <VoiceControl compact />
            <MobileNav />
          </div>
          <TourCaption />
          <TeleportCaption />
          <AscendCaption />
          <SettingsDialog />
          <SearchCommand />
          <ExploreDialog />
          <PersonaPicker />
          <BusinessDialog />
        </>
      ) : (
        <>
          <TopBar />
          <DropIn mobile={false} />
          {layersOpen && <LayerPanel />}
          {/* The right column mirrors the layer column: same width, same top, same
              gutter, and it scrolls as one when a dossier runs past the frame.
              p-px and the 1 px offsets leave room for the panels' corner brackets. */}
          <div
            data-hud-occluder
            className="desk-hud-only map-panel-stack pointer-events-none absolute right-3 top-[76px] z-30 flex max-h-[calc(100dvh-156px)] w-[var(--col-w)] max-w-[calc(100vw-24px)] flex-col gap-3 overflow-y-auto [scrollbar-width:thin]"
          >
            <LiveWorldPanel />
            <FieldTripPanel />
            <StrataRail />
            <StartHere />
            <MeasurePanel />
            <AreaPanel />
            <WhatsHerePanel />
            <AskJevOverlay />
            <WaterReportPanel />
            <MarketReportPanel />
            <SpaceWeatherPanel />
            <IndicatorsPanel />
            <ReleasesPanel />
            <WatchlistPanel />
            <InfoPanel />
          </div>
          <div data-hud-occluder className="map-screener pointer-events-none absolute bottom-16 right-3 z-30 max-w-[calc(100vw-24px)]">
            <ScreenerPanel />
          </div>
          {/* One row at the bottom, under the captions, the legend and the screener: the voice bar, the clock and Drop in, which has the middle when it is alone. */}
          <BottomRow>
            <VoiceControl />
            <Timeline />
            <CityButton mobile={false} />
          </BottomRow>
          <FieldLegendHud />
          <TourCaption />
          <TeleportCaption />
          <AscendCaption />
          <SettingsDialog />
          <SearchCommand />
          <ExploreDialog />
          <PersonaPicker />
          <BusinessDialog />
          <DeskLayout />
        </>
      )}
      </div>
    </main>
  );
}

/** Minimal chrome for ?embed=1: brand and a way out. Cesium's own credits stay. */
function EmbedBadge() {
  return (
    <a
      href={typeof window === "undefined" ? "/" : window.location.href.replace(/([?&])embed=1&?/, "$1").replace(/[?&]$/, "")}
      target="_blank"
      rel="noreferrer"
      className="hud-panel pointer-events-auto absolute left-3 top-3 z-30 flex items-center gap-2.5 px-3 py-1.5 text-[10px] text-foreground hover:text-primary"
      title="Open the full cockpit"
    >
      <span className="hud-lamp" aria-hidden />
      Embedding Atlas
      <span className="text-muted-foreground">· open full view</span>
    </a>
  );
}

/** The desk workspace covers the right of the screen, so the row ends where its pane begins. */
function BottomRow({ children }: { children: ReactNode }) {
  const pane = useDesk((s) => (s.mode === "desk" ? s.paneWidth : null));
  return (
    <div
      className={`pointer-events-none absolute inset-x-3 bottom-3 z-30 grid items-end justify-center gap-2 ${pane == null ? "grid-cols-[minmax(0,1fr)_minmax(0,auto)_minmax(min-content,1fr)]" : "grid-cols-[minmax(0,1fr)_minmax(0,auto)_minmax(0,1fr)]"}`}
      style={pane == null ? undefined : { right: `calc(min(${pane}px, ${PANE_MAX_FRACTION * 100}vw) + 12px)` }}
    >
      {children}
    </div>
  );
}
