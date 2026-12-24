import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command, CommandList } from "@/components/ui/command";
import WhatsHerePanel from "@/components/hud/WhatsHerePanel";
import { heightForPlace, type GeocodeHit } from "@/components/hud/SearchCommand";
import { useHere } from "@/lib/whatshere/here";
import CityRow from "./CityRow";
import { copyLink } from "./LinkButton";
import { DropCommandItem, DropPlaceItem } from "./SearchItems";

const did = vi.hoisted(() => ({ order: [] as unknown[] }));
vi.mock("@/lib/dropin/actions", async (original) => ({
  ...(await original<typeof import("@/lib/dropin/actions")>()),
  dropInAt: (...a: unknown[]) => { did.order.push(["at", ...a]); },
  startDropIn: (...a: unknown[]) => { did.order.push(["start", ...a]); },
}));

const PARIS: GeocodeHit = { name: "Paris, Ile-de-France, France", lat: 48.8536, lon: 2.3338, type: "city", bbox: [2.22, 48.81, 2.47, 48.9] };
const FRANCE: GeocodeHit = { name: "France", lat: 46.6, lon: 1.9, type: "country", bbox: [-5.1, 41.3, 9.6, 51.1] };
const closes = () => { did.order.push("closed"); };
const row = (hit: GeocodeHit) => DropPlaceItem({ hit, height: heightForPlace(hit), value: "x", onSelect: closes }) as ReactElement<{ onSelect: () => void }> | null;
const drawn = (item: ReactElement | null) => renderToStaticMarkup(<Command shouldFilter={false}><CommandList>{item}</CommandList></Command>);
let coarse = false;

beforeEach(() => {
  did.order = [];
  coarse = false;
  vi.stubEnv("BREAKWATER_DROP_IN", "page");
  vi.stubGlobal("window", { matchMedia: () => ({ matches: coarse }), location: { origin: "https://map.example", search: "" } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Drop in from the search", () => {
  it("names the place, is a full target on a phone, and closes the search before it goes", () => {
    const html = drawn(row(PARIS));
    expect(html).toContain("Drop in at Paris<");
    expect(html).toMatch(/role="option"/);
    expect(html).toContain("max-md:min-h-11 pointer-coarse:min-h-11");
    row(PARIS)!.props.onSelect();
    expect(did.order).toEqual(["closed", ["at", { lat: 48.8536, lon: 2.3338 }]]);
  });

  it("is not there for a country, past the limits or in a build without Drop in", () => {
    expect(row(FRANCE)).toBeNull();
    expect(row({ ...PARIS, lat: 85 })).toBeNull();
    expect(row({ ...PARIS, lon: 180 })).toBeNull();
    expect(row({ ...PARIS, bbox: undefined })).not.toBeNull();
    vi.stubEnv("BREAKWATER_DROP_IN", "");
    expect(row(PARIS)).toBeNull();
    expect(DropCommandItem({ onSelect: closes })).toBeNull();
  });

  it("is a command too, aimed with the middle of the map", () => {
    const command = DropCommandItem({ onSelect: closes }) as ReactElement<{ onSelect: () => void }>;
    expect(drawn(command)).toContain("Drop in: from the map to any street");
    command.props.onSelect();
    coarse = true;
    command.props.onSelect();
    expect(did.order).toEqual(["closed", ["start", "keys"], "closed", ["start", "touch"]]);
  });
});

describe("Drop into a city in the first-visit chooser", () => {
  const button = () => CityRow({ onStart: closes }) as ReactElement<{ onClick: (e: { detail: number }) => void }> | null;
  it("closes the chooser and always lets the visitor pick", () => {
    expect(renderToStaticMarkup(<CityRow onStart={closes} />)).toMatch(/<button type="button" class="[^"]*min-h-\[72px\].*Drop into a city/);
    button()!.props.onClick({ detail: 1 });
    button()!.props.onClick({ detail: 0 });
    coarse = true;
    button()!.props.onClick({ detail: 1 });
    expect(did.order).toEqual(["closed", ["start", "mouse", true], "closed", ["start", "keys", true], "closed", ["start", "touch", true]]);
  });
  it("is not there in a build without Drop in", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "");
    expect(button()).toBeNull();
  });
});

describe("a build that opens the separate game", () => {
  it("keeps its one button and gets none of the page's further ways in", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    expect(row(PARIS)).toBeNull();
    expect(DropCommandItem({ onSelect: closes })).toBeNull();
    expect(CityRow({ onStart: closes })).toBeNull();
  });
});

describe("the link in What's here", () => {
  const first = useHere.getInitialState();
  const was = { ...first };
  afterEach(() => { Object.assign(first, was); });
  const panel = (lat: number, lon: number) => {
    Object.assign(first, { pick: { lat, lon, seq: 1, parts: {} } });
    return renderToStaticMarkup(<WhatsHerePanel />);
  };
  it("is a full target with a line that is read out, where Drop in opens something", () => {
    expect(panel(48.8536, 2.3338)).toMatch(/<button type="button" title="Whoever opens it lands at this spot" class="[^"]*min-h-11[^"]*">.*Copy a link to this spot<\/button><p role="status"/);
    expect(panel(85, 0)).not.toContain("Copy a link to this spot");
    vi.stubEnv("BREAKWATER_DROP_IN", "");
    expect(panel(48.8536, 2.3338)).not.toContain("Copy a link to this spot");
  });
  it("says the link itself when it cannot be copied", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyLink("/drop/index.html?lat=1")).toBe("Link copied");
    expect(writeText).toHaveBeenCalledWith("https://map.example/drop/index.html?lat=1");
    vi.stubGlobal("navigator", {});
    expect(await copyLink("/drop/index.html?lat=1")).toBe("https://map.example/drop/index.html?lat=1");
  });
});
