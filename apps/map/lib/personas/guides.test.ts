import { describe, expect, it } from "vitest";
import { GUIDE_BY_ID } from "./guides";
import { PERSONAS } from "./registry";

const API_EXAMPLES = {
  "/api/economy?op=report&lon=-97.75&lat=30.3": "Austin market report example",
  "/api/economy?op=sectors&fips=48453": "Travis County industry mix example",
  "/api/water?op=report&lon=-98.49&lat=29.42": "San Antonio water report example",
  "/api/catalog": "Public data catalog example",
} as const;

describe("professional guides", () => {
  it("covers every lens with two native actions followed by a business connection", () => {
    expect(Object.keys(GUIDE_BY_ID).sort()).toEqual(PERSONAS.map(({ id }) => id).sort());
    const nativePanels = new Set(["market", "screen", "signals", "releases", "watch", "water", "layers", "strata", "explore"]);
    for (const persona of PERSONAS) {
      const guide = GUIDE_BY_ID[persona.id];
      expect(guide.steps, persona.id).toHaveLength(3);
      expect(guide.outcome.trim().split(/\s+/).length, persona.id).toBeLessThan(12);
      const [first, second, third] = guide.steps;
      expect(first.action).toMatchObject({ panel: persona.id === "civic" ? "strata" : persona.open ?? "layers" });
      expect("panel" in second.action && nativePanels.has(second.action.panel), persona.id).toBe(true);
      expect(third.action).toEqual({ label: "Use in your business", connect: true });
      for (const step of guide.steps) {
        expect(step.title.trim()).not.toBe("");
        expect(step.action.label.trim()).not.toBe("");
        expect(step.description.trim().split(/\s+/).length, step.title).toBeLessThan(30);
        expect(step.description).toMatch(/^[^.?!]+\.$/);
      }
    }
  });

  it("uses verified named API examples and distinct prompts that require citations", () => {
    const prompts = new Set<string>();
    for (const [id, guide] of Object.entries(GUIDE_BY_ID)) {
      expect(Object.hasOwn(API_EXAMPLES, guide.apiPath), id).toBe(true);
      expect(guide.apiLabel, id).toBe(API_EXAMPLES[guide.apiPath as keyof typeof API_EXAMPLES]);
      expect(guide.aiPrompt, id).toMatch(/cite the publisher and observation or release date/i);
      expect(guide.aiPrompt, id).toMatch(/list missing fields and cite any reason/i);
      prompts.add(guide.aiPrompt);
    }
    expect(prompts.size).toBe(PERSONAS.length);
  });

  it("uses a shared annual port reporting period and a watchable USGS gauge", () => {
    expect(GUIDE_BY_ID.trader.aiPrompt).toMatch(/annual container volumes \(TEU\).*reporting year available for both ports/);
    expect(GUIDE_BY_ID.water.steps[1].description).toMatch(/USGS gauge.*Add selected in Watchlists/);
  });
});
