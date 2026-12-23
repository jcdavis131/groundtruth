import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropOffer, type DropOffer } from "@/lib/dropin/city";
import { useOffer } from "@/lib/dropin/offer";
import { useAscend } from "@/lib/fabric/strataClient";
import { useTeleport } from "@/lib/live/teleportStore";
import { useGlobe } from "@/lib/store/globe";
import CityButton, { OfferButton } from "./CityButton";

const ready = dropOffer({ centre: [-97.7431, 30.2672], under: [-97.7431, 30.2], height: 9_000 });
const waiting: DropOffer[] = [{ state: "too-high" }, { state: "outside" }, { state: "no-view" }];

describe("the drop-in button over a city", () => {
  it("is a named 44 px button", () => {
    const html = renderToStaticMarkup(<OfferButton offer={ready} onDrop={vi.fn()} />);
    // The spoken name starts with the visible words, so voice control can press it.
    expect(html).toMatch(/aria-label="Drop in: [^"]+"/);
    expect(html).toMatch(/<button [^>]*class="[^"]*min-h-11 min-w-11/);
    expect(html).toContain("focus-visible:outline-2");
    // hud-enter is switched off under prefers-reduced-motion in globals.css; nothing else moves.
    expect(html).not.toMatch(/animate-|transition/);
  });

  it("drops in at the middle of the view", () => {
    const onDrop = vi.fn();
    const div = OfferButton({ offer: ready, onDrop })!;
    div.props.children.props.onClick();
    expect(onDrop).toHaveBeenCalledWith({ lat: 30.2672, lon: -97.7431 });
  });

  it("is absent wherever there is no city to open", () => {
    for (const offer of waiting) expect(renderToStaticMarkup(<OfferButton offer={offer} onDrop={vi.fn()} />)).toBe("");
  });
});

describe("the button under a phone's captions", () => {
  // Static markup reads a zustand store's first state, so a test writes there and puts it back.
  const undo: Array<() => void> = [];
  function show<T extends object>(store: { getInitialState: () => T }, patch: Partial<T>) {
    const first = store.getInitialState();
    const was = { ...first };
    undo.push(() => Object.assign(first, was));
    Object.assign(first, patch);
  }
  // next.config.ts sets this in a build.
  beforeEach(() => { vi.stubEnv("BREAKWATER_DROP_IN", "page"); });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const back of undo.splice(0).reverse()) back();
  });
  const drawn = (mobile: boolean) => renderToStaticMarkup(<CityButton mobile={mobile} />).includes("Drop in: ");

  it.each<[string, () => void]>([
    ["a tour", () => show(useGlobe, { tour: { ...useGlobe.getInitialState().tour, active: true } })],
    ["a teleport", () => show(useTeleport, { active: true })],
    ["an ascent", () => show(useAscend, { active: true })],
  ])("goes away for %s, and stays on a wide screen, where the caption is at the bottom", (_, start) => {
    show(useOffer, { offer: ready });
    expect(drawn(true)).toBe(true);
    start();
    expect(drawn(true)).toBe(false);
    expect(drawn(false)).toBe(true);
  });
});
