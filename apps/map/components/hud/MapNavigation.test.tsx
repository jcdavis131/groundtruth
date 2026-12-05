import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { useMobile } from "@/lib/mobile/store";
import { type PersonaId } from "@/lib/personas/registry";
import { usePlay } from "@/lib/play/store";
import { useGlobe } from "@/lib/store/globe";
import { primaryPanelFor, toggleMapMeasure } from "./MapToolsMenu";
import MobileNav from "./MobileNav";

describe("primary map controls", () => {
  it("uses the relevant guide or lens destination for every field", () => {
    const expected: Record<PersonaId, ReturnType<typeof primaryPanelFor>> = {
      realestate: "market",
      economist: "signals",
      trader: "signals",
      water: "water",
      logistics: "signals",
      banking: "market",
      civic: "strata",
      explorer: "water",
    };
    for (const [id, panel] of Object.entries(expected)) {
      expect(primaryPanelFor(id as PersonaId)).toBe(panel);
    }
    expect(primaryPanelFor(null)).toBe("water");
  });

  it("renders four unscrolled phone destinations and leaves the lens in the header", () => {
    const html = renderToStaticMarkup(<MobileNav />);
    expect(html.match(/<button[\s>]/g)).toHaveLength(4);
    expect(html).toContain('id="map-layers-trigger"');
    expect(html).toContain('id="map-role-trigger"');
    expect(html).toContain('id="map-tools-trigger"');
    expect(html).not.toContain('id="professional-lens-trigger"');
    expect(html).not.toContain("overflow-x-auto");
  });

  it("expands a peek to measure without clearing the selection or the saved shape", () => {
    const { measure, selected } = useGlobe.getState();
    const { sheet } = useMobile.getState();
    const { mode } = usePlay.getState();
    const shape = { kind: "line" as const, points: [[0, 0], [1, 1]] as [number, number][] };
    const selection = { layer: "water" as const, id: "existing-selection" };
    try {
      useGlobe.getState().setMeasure({ mode: "off", shape });
      useGlobe.getState().select(selection);
      useMobile.getState().setSheet("peek");
      usePlay.getState().setMode("command");

      toggleMapMeasure(true);
      expect(useMobile.getState().sheet).toBe("half");
      expect(usePlay.getState().mode).toBe("off");
      expect(useGlobe.getState().measure.mode).toBe("distance");

      toggleMapMeasure(true);
      expect(useGlobe.getState().measure).toMatchObject({ mode: "off", shape });
      expect(useGlobe.getState().selected).toEqual(selection);
    } finally {
      useGlobe.getState().setMeasure(measure);
      useGlobe.getState().select(selected);
      useMobile.getState().setSheet(sheet);
      usePlay.getState().setMode(mode);
    }
  });
});
