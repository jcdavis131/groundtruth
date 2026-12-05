// Lens selection and guide progress persist in localStorage. `?lens=` on a
// permalink wins over the stored choice for that visit.

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { LAYER_IDS } from "@/lib/layers/types";
import { useGlobe } from "@/lib/store/globe";
import { useIndicators } from "@/lib/indicators/store";
import { useScreener } from "@/lib/screener/store";
import { closeAllPanels } from "@/lib/mobile/store";
import { isMobileViewport } from "@/lib/hooks/useIsMobile";
import { flyTo } from "@/lib/globe/camera";
import { PERSONA_BY_ID, type Persona, type PersonaId } from "./registry";
import { setPanel } from "./actions";
import { GUIDE_BY_ID } from "./guides";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

function isKnownPersonaId(value: unknown): value is PersonaId {
  return typeof value === "string" && Object.hasOwn(PERSONA_BY_ID, value);
}

function isGuideStep(id: PersonaId, value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < GUIDE_BY_ID[id].steps.length;
}

function ownProperty(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, key)) return undefined;
  return (value as Record<string, unknown>)[key];
}

function readGuideSteps(value: unknown): Partial<Record<PersonaId, number>> {
  const steps: Partial<Record<PersonaId, number>> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return steps;
  for (const [id, index] of Object.entries(value)) {
    if (isKnownPersonaId(id) && isGuideStep(id, index)) steps[id] = index;
  }
  return steps;
}

interface PersonaState {
  /** null until the visitor has chosen (or skipped) once. */
  personaId: PersonaId | null;
  pickerOpen: boolean;
  connectOpen: boolean;
  /** Lens ids whose "Start here" card was dismissed. */
  dismissedSteps: PersonaId[];
  /** Current zero-based step per lens. A lens with no entry starts at step zero. */
  guideSteps: Partial<Record<PersonaId, number>>;
  setPickerOpen: (open: boolean) => void;
  setConnectOpen: (open: boolean) => void;
  dismissSteps: (id: PersonaId) => void;
  setGuideStep: (id: PersonaId, index: number) => void;
  resumeGuide: (id: PersonaId) => void;
  restartGuide: (id: PersonaId) => void;
  /** Record the choice without touching the globe (used by permalinks and tests). */
  setPersonaId: (id: PersonaId) => void;
}

export const useLens = create<PersonaState>()(
  persist(
    (set) => ({
      personaId: null,
      pickerOpen: false,
      connectOpen: false,
      dismissedSteps: [],
      guideSteps: {},
      setPickerOpen: (pickerOpen) => set({ pickerOpen }),
      setConnectOpen: (connectOpen) => set({ connectOpen }),
      dismissSteps: (id) => {
        if (!isKnownPersonaId(id)) return;
        set((s) => s.dismissedSteps.includes(id) ? s : { dismissedSteps: [...s.dismissedSteps, id] });
      },
      setGuideStep: (id, index) => {
        if (!isKnownPersonaId(id) || !isGuideStep(id, index)) return;
        set((s) => ({ guideSteps: { ...s.guideSteps, [id]: index } }));
      },
      resumeGuide: (id) => {
        if (isKnownPersonaId(id)) set((s) => ({ dismissedSteps: s.dismissedSteps.filter((dismissed) => dismissed !== id) }));
      },
      restartGuide: (id) => {
        if (!isKnownPersonaId(id)) return;
        set((s) => ({
          dismissedSteps: s.dismissedSteps.filter((dismissed) => dismissed !== id),
          guideSteps: { ...s.guideSteps, [id]: 0 },
        }));
      },
      setPersonaId: (personaId) => {
        if (isKnownPersonaId(personaId)) set({ personaId });
      },
    }),
    {
      name: "gev:lens",
      // No window (server render, tests): a throwaway in-memory storage.
      storage: createJSONStorage(() => (typeof window === "undefined" ? memoryStorage() : window.localStorage)),
      partialize: (s) => ({ personaId: s.personaId, dismissedSteps: s.dismissedSteps, guideSteps: s.guideSteps }),
      merge: (persisted, current) => {
        const personaId = ownProperty(persisted, "personaId");
        const dismissed = ownProperty(persisted, "dismissedSteps");
        return {
          ...current,
          personaId: isKnownPersonaId(personaId) ? personaId : null,
          dismissedSteps: Array.isArray(dismissed) ? [...new Set(dismissed.filter(isKnownPersonaId))] : [],
          guideSteps: readGuideSteps(ownProperty(persisted, "guideSteps")),
        };
      },
    },
  ),
);

export function currentPersona(): Persona | null {
  const id = useLens.getState().personaId;
  return id ? PERSONA_BY_ID[id] : null;
}

export interface ApplyOptions {
  /** Fly to the lens's starting view (false when a permalink already carries a camera). */
  fly?: boolean;
  /** Also set layers, panels and defaults (false to only record the choice). */
  configure?: boolean;
  /** Treat the viewport as a phone regardless of the media query (tests). */
  mobile?: boolean;
}

/** Layers a lens switches on for this viewport. */
export function layersFor(p: Persona, mobile: boolean): Persona["layers"] {
  if (!mobile || !p.heavy) return p.layers;
  const heavy = new Set(p.heavy);
  return p.layers.filter((l) => !heavy.has(l));
}

/**
 * Switch the cockpit to a lens: layers on/off, the arrival panel, the
 * indicator category and screener defaults, and the camera. Everything is
 * still reachable afterwards; a lens is a starting point, not a cage.
 */
export function applyPersona(id: PersonaId, opts: ApplyOptions = {}): Persona {
  const p = PERSONA_BY_ID[id];
  const mobile = opts.mobile ?? isMobileViewport();
  useLens.getState().setPersonaId(id);
  useLens.getState().setPickerOpen(false);
  if (opts.configure === false) return p;
  const g = useGlobe.getState();
  const on = new Set(layersFor(p, mobile));
  for (const l of LAYER_IDS) g.setLayer(l, on.has(l));
  closeAllPanels();
  if (p.indicatorCategory) useIndicators.getState().setCategory(p.indicatorCategory);
  if (p.screener) {
    const s = useScreener.getState();
    s.setKind(p.screener.kind);
    s.setQueryText(p.screener.query);
  }
  if (p.open) setPanel(p.open, true);
  if (opts.fly !== false) {
    const reducedMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    flyTo(p.start.lon, p.start.lat, { height: p.start.height, durationS: reducedMotion ? 0 : 3 });
  }
  g.pushLog({ level: "info", text: `Lens: ${p.title}. ${p.tagline}` });
  return p;
}
