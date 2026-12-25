// The window draws into a portal, which server markup leaves out, so the dialog is a stand-in that draws in place.
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FEATURED, PRESETS } from "@/lib/explore/presets";
import { useLens } from "@/lib/personas/store";
import { useGlobe } from "@/lib/store/globe";
import { useTeleport } from "@/lib/live/teleportStore";
import { exportGauges } from "@/lib/explore/export";
import ExploreDialog, { liveNow, startTour } from "./ExploreDialog";
import MobileTopBar from "./MobileTopBar";
import TeleportCaption from "./TeleportCaption";
import TourCaption from "./TourCaption";

vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  return { Dialog: Pass, DialogContent: Pass, DialogDescription: Pass, DialogHeader: Pass, DialogTitle: Pass };
});

const undo: Array<() => void> = [];
function show<T extends object>(store: { getInitialState: () => T }, patch: Partial<T>) {
  const first = store.getInitialState();
  const was = { ...first };
  undo.push(() => Object.assign(first, was));
  Object.assign(first, patch);
}
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const drawn = () => renderToStaticMarkup(<ExploreDialog />);
const buttons = (html: string) => [...html.matchAll(/<button.*?<\/button>/g)].map((m) => m[0]);

describe("Explore", () => {
  afterEach(() => { for (const back of undo.splice(0).reverse()) back(); });

  it("has the two flights first, the choice of a field, then eight places, the way to the others, and the files at the end", () => {
    const html = drawn();
    const names = buttons(html).filter((b) => !b.includes("Copy link to")).map(words);
    expect(names.slice(0, 3)).toEqual(["Play the tour", "Live now", "Choose a field"]);
    FEATURED.forEach((p, i) => expect(names[3 + i]).toMatch(new RegExp(`^${p.title.replace(/[^\w ]/g, ".")}`)));
    expect(names.slice(11)).toEqual([`More places (${PRESETS.length - 8})`, "Use in your business", "Gauges CSV", "Turbidity chips GeoJSON", "Counties CSV", "Ports & crossings CSV"]);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toMatch(/iframe|field trip/i);
  });

  it("has a full target for every button and no small print", () => {
    const html = drawn();
    for (const b of buttons(html)) expect(b).toMatch(/^<button [^>]*class="[^"]*(min-h-11|size-11)/);
    expect(html).not.toMatch(/text-\[(8|9|10)/);
  });

  it("waits for the globe before a flight, and says how much is loaded", () => {
    const flights = () => buttons(drawn()).slice(0, 2).map((b) => b.includes("disabled="));
    expect(flights()).toEqual([true, true]);
    show(useGlobe, { ready: true, status: { water: { count: 1234 } } as never });
    expect(flights()).toEqual([false, false]);
    expect(words(drawn())).toContain("Gauges CSV (1,234)");
  });

  it("takes a visitor who only explores for one without a field", () => {
    show(useLens, { personaId: "explorer" });
    expect(words(drawn())).toContain("For your work Choose a field");
  });

  it("says why a file cannot be saved", () => {
    expect(exportGauges()).toMatch(/^No gauges loaded/);
    expect(useGlobe.getState().log[0]).toMatchObject({ level: "warn", text: expect.stringMatching(/^No gauges loaded/) });
  });

  it("Live now ends a tour, asks again after a list that never came, and goes on to the next from a list", () => {
    const start = vi.fn(async () => {});
    const next = vi.fn();
    const was = useTeleport.getState();
    try {
      startTour();
      expect(useGlobe.getState().tour).toMatchObject({ active: true, index: 0, paused: false });
      useTeleport.setState({ start, next, active: true, status: "error", items: [] });
      liveNow();
      expect(useGlobe.getState().tour.active).toBe(false);
      expect([start.mock.calls.length, next.mock.calls.length]).toEqual([1, 0]);
      useTeleport.setState({ items: [{ id: "a" }] as never });
      liveNow();
      expect([start.mock.calls.length, next.mock.calls.length]).toEqual([1, 1]);
    } finally {
      useTeleport.setState(was);
    }
  });

  it("has the places of a chosen field above the others, and the way to another field", () => {
    expect(drawn()).not.toContain("For your field");
    show(useLens, { personaId: "water" });
    const own = words(drawn().split('aria-labelledby="explore-own"')[1].split("</section>")[0]);
    expect(own).toMatch(/^[^"]*For your field: .*Calaveras & Braunig.*Lake Mead & Hoover Dam Change field$/);
  });
});

describe("the card of a guided flight", () => {
  afterEach(() => { for (const back of undo.splice(0).reverse()) back(); });
  const examples = () => /<div class="([^"]*)" aria-label="Example searches"/.exec(renderToStaticMarkup(<MobileTopBar />))![1];

  it.each([
    ["the tour", () => show(useGlobe, { tour: { ...useGlobe.getInitialState().tour, active: true } }), TourCaption],
    ["Live now", () => show(useTeleport, { active: true }), TeleportCaption],
  ])("of %s takes the place of the examples on a phone, with full buttons and a way out", (_, start, Card) => {
    expect(examples()).not.toContain("invisible");
    start();
    expect(examples()).toContain("invisible");
    const card = renderToStaticMarkup(<Card />);
    expect(card).toMatch(/aria-label="Stop /);
    expect(buttons(card).length).toBe(3);
    for (const b of buttons(card)) expect(b).toContain("min-h-11");
    expect(card).not.toMatch(/text-\[(8|9|10)/);
  });
});
