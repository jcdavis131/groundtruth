import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/globe/camera", () => ({ flyTo: vi.fn() }));

import { applyPersona, layersFor, useLens } from "./store";
import { PERSONA_BY_ID, type PersonaId } from "./registry";
import { useGlobe } from "@/lib/store/globe";
import { useIndicators } from "@/lib/indicators/store";
import { useScreener } from "@/lib/screener/store";
import { openPanels } from "@/lib/mobile/store";
import { flyTo } from "@/lib/globe/camera";

const STORAGE_KEY = "gev:lens";

function lensStorage() {
  const storage = useLens.persist.getOptions().storage;
  if (!storage) throw new Error("Expected lens storage to be available");
  return storage;
}

async function hydrate(state: unknown) {
  await lensStorage().setItem(STORAGE_KEY, { state: state as ReturnType<typeof useLens.getState>, version: 0 });
  await useLens.persist.rehydrate();
}

describe("lens store", () => {
  beforeEach(() => {
    useLens.setState({ ...useLens.getInitialState(), pickerOpen: true }, true);
    vi.mocked(flyTo).mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("drops heavy layers on phones only", () => {
    const p = PERSONA_BY_ID.explorer;
    expect(layersFor(p, false)).toContain("satellites");
    expect(layersFor(p, true)).not.toContain("satellites");
    expect(layersFor(PERSONA_BY_ID.water, true)).toEqual(PERSONA_BY_ID.water.layers);
  });

  it("applies a lens: layers, panel, defaults, camera, picker closed", () => {
    applyPersona("realestate", { mobile: false });
    const g = useGlobe.getState();
    expect(g.layers.realestate).toBe(true);
    expect(g.layers.commerce).toBe(true);
    expect(g.layers.aircraft).toBe(false);
    expect(openPanels()).toEqual(["market"]);
    expect(useIndicators.getState().category).toBe("housing");
    expect(useScreener.getState().kind).toBe("county");
    expect(useScreener.getState().queryText).toContain("momentum");
    expect(useLens.getState().personaId).toBe("realestate");
    expect(useLens.getState().pickerOpen).toBe(false);
    expect(flyTo).toHaveBeenCalledWith(-97.75, 30.3, { height: 160_000, durationS: 3 });
  });

  it.each([
    { reducedMotion: true, durationS: 0 },
    { reducedMotion: false, durationS: 3 },
  ])("applies a $durationS-second camera transition when reduced motion is $reducedMotion", ({ reducedMotion, durationS }) => {
    const matchMedia = vi.fn().mockReturnValue({ matches: reducedMotion });
    vi.stubGlobal("window", { matchMedia });

    applyPersona("realestate", { mobile: false });

    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
    expect(flyTo).toHaveBeenCalledWith(-97.75, 30.3, { height: 160_000, durationS });
  });

  it("switching lenses closes the previous panels and can skip the flight", () => {
    applyPersona("realestate", { mobile: false });
    applyPersona("water", { mobile: true, fly: false });
    expect(openPanels()).toEqual(["water"]);
    expect(useGlobe.getState().layers.realestate).toBe(false);
    expect(useGlobe.getState().layers.turbidity).toBe(true);
    expect(flyTo).toHaveBeenCalledTimes(1);
  });

  it("configure:false only records the choice", () => {
    applyPersona("realestate", { mobile: false });
    applyPersona("trader", { configure: false });
    expect(useLens.getState().personaId).toBe("trader");
    expect(useGlobe.getState().layers.realestate).toBe(true);
  });

  it("dismissing steps is idempotent", () => {
    useLens.getState().dismissSteps("water");
    useLens.getState().dismissSteps("water");
    expect(useLens.getState().dismissedSteps).toEqual(["water"]);
  });

  it("resumes and restarts progress independently for each lens", () => {
    const { setGuideStep, dismissSteps, resumeGuide, restartGuide } = useLens.getState();
    setGuideStep("water", 2);
    setGuideStep("banking", 1);
    dismissSteps("water");
    dismissSteps("banking");
    expect(useLens.getState()).toMatchObject({ guideSteps: { water: 2, banking: 1 }, dismissedSteps: ["water", "banking"] });

    resumeGuide("water");
    expect(useLens.getState()).toMatchObject({ guideSteps: { water: 2, banking: 1 }, dismissedSteps: ["banking"] });

    restartGuide("banking");
    expect(useLens.getState()).toMatchObject({ guideSteps: { water: 2, banking: 0 }, dismissedSteps: [] });
  });

  it("persists step progress and dismissal across hydration with no open dialog", async () => {
    const { setPersonaId, setGuideStep, dismissSteps, setConnectOpen } = useLens.getState();
    setPersonaId("civic");
    setGuideStep("civic", 2);
    dismissSteps("civic");
    setConnectOpen(true);

    const saved = await lensStorage().getItem(STORAGE_KEY);
    expect(saved?.state).toEqual({ personaId: "civic", dismissedSteps: ["civic"], guideSteps: { civic: 2 } });
    useLens.setState(useLens.getInitialState(), true);
    await hydrate(saved?.state);
    expect(useLens.getState()).toMatchObject({ personaId: "civic", dismissedSteps: ["civic"], guideSteps: { civic: 2 }, connectOpen: false });
  });

  it("keeps legacy lens choice and dismissal when no progress was saved", async () => {
    await hydrate({ personaId: "water", dismissedSteps: ["water"] });
    expect(useLens.getState()).toMatchObject({ personaId: "water", dismissedSteps: ["water"], guideSteps: {} });
  });

  it("ignores malformed saved fields, inherited ids and attempts to restore dialogs", async () => {
    await hydrate(JSON.parse(`{
      "personaId": "constructor",
      "dismissedSteps": ["banking", "banking", "toString", "__proto__", 1],
      "guideSteps": {"water": 1, "civic": 3, "trader": -1, "economist": 1.5, "explorer": "2", "constructor": 1, "__proto__": 2},
      "connectOpen": true
    }`));
    expect(useLens.getState()).toMatchObject({ personaId: null, dismissedSteps: ["banking"], connectOpen: false });
    expect(useLens.getState().guideSteps).toEqual({ water: 1 });

    await hydrate({ personaId: null, dismissedSteps: "water", guideSteps: [0, 1, 2] });
    expect(useLens.getState()).toMatchObject({ personaId: null, dismissedSteps: [], guideSteps: {} });
  });

  it("ignores progress inherited from a prototype", () => {
    const merge = useLens.persist.getOptions().merge;
    if (!merge) throw new Error("Expected a merge implementation for lens storage");
    const current = useLens.getState();
    const guideSteps = Object.assign(Object.create({ banking: 2 }), { water: 1 });
    expect(merge({ guideSteps }, current).guideSteps).toEqual({ water: 1 });
    expect(merge(Object.create({ guideSteps: { civic: 2 }, personaId: "civic" }), current))
      .toMatchObject({ personaId: null, guideSteps: {} });
  });

  it("rejects invalid step writes without changing the last valid step", () => {
    const { setGuideStep, setPersonaId, dismissSteps, restartGuide } = useLens.getState();
    setGuideStep("water", 1);
    for (const index of [-1, 3, 1.5, NaN, Infinity]) setGuideStep("water", index);
    const inheritedId = "constructor" as PersonaId;
    setGuideStep(inheritedId, 1);
    setPersonaId(inheritedId);
    dismissSteps(inheritedId);
    restartGuide(inheritedId);
    expect(useLens.getState()).toMatchObject({ personaId: null, dismissedSteps: [] });
    expect(useLens.getState().guideSteps).toEqual({ water: 1 });
  });
});
