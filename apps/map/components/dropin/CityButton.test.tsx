import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { dropOffer, type DropOffer } from "@/lib/dropin/city";
import { OfferButton } from "./CityButton";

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
