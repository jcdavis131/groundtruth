// The keys of the globe page, and two things that only the whole page shows. Keys are listened for in
// effects, so the cockpit runs under the real React client, with its top bar and Tools menu; the panels, the
// globe and the dialogs are stand-ins, and the few DOM calls React makes go to `fakeElement`.
import { readFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useDesk } from "@/lib/desk/store";
import { begin, IDLE, useDropIn } from "@/lib/dropin/store";
import { useFieldTrip } from "@/lib/fieldtrip/store";
import { useLiveWorldSession } from "@/lib/liveWorld/session";
import { closeAllPanels, openPanels } from "@/lib/mobile/store";
import { useGlobe } from "@/lib/store/globe";

const noop = () => {};
// The stores read what the browser has saved while they load, so the window is there before them.
const keyListeners = vi.hoisted(() => {
  const listeners = new Set<(e: unknown) => void>();
  const saved = new Map([["gev:play", JSON.stringify({ state: { mode: "command", conquered: [] }, version: 0 })]]);
  const mute = () => {};
  vi.stubGlobal("window", {
    location: { search: "", pathname: "/" }, matchMedia: () => ({ matches: false, addEventListener: mute, removeEventListener: mute }),
    localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) },
    addEventListener: (type: string, f: (e: unknown) => void) => { if (type === "keydown") listeners.add(f); },
    removeEventListener: (_: string, f: (e: unknown) => void) => { listeners.delete(f); },
  });
  return listeners;
});

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@base-ui/react/popover", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  return { Popover: { Root: Pass, Trigger: Pass, Portal: Pass, Positioner: Pass, Popup: Pass, Title: Pass } };
});

function fakeElement(tag: string, doc: object) {
  return {
    nodeType: 1, nodeName: tag, tagName: tag, namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: doc, style: {}, dataset: {},
    setAttribute: noop, removeAttribute: noop, addEventListener: noop, removeEventListener: noop,
    appendChild(child: { parentNode?: unknown }) { child.parentNode = this; }, insertBefore: noop, removeChild: noop, focus: noop,
    // An element that holds nothing but words gets them without a text node of its own.
    nodeValue: "", set textContent(words: string) { this.nodeValue = words; texts.push(this); },
  };
}

let root: Root;
/** The parts of the page that are stand-ins here and were drawn. */
const drawn = new Set<string>();
/** Every text React wrote: the text nodes, and the elements that hold nothing else. */
const texts: Array<{ nodeValue: string }> = [];
/** React hears every click at its root. */
const clickListeners: Array<(e: unknown) => void> = [];
/** What is open right after the page came up. */
let first: string[];

/** Press a key on the page; true when something took it. */
async function press(key: string): Promise<boolean> {
  const e = { key, target: null, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  await act(async () => { for (const listen of [...keyListeners]) listen(e); });
  return e.defaultPrevented;
}

/** Click the entry with these words. */
async function click(words: string) {
  const target = texts.findLast((text) => text.nodeValue === words);
  expect(target, words).toBeDefined();
  await act(async () => { for (const listen of clickListeners) listen({ type: "click", target, button: 0 }); });
}

beforeAll(async () => {
  const doc: Record<string, unknown> = {
    nodeType: 9, activeElement: null, documentElement: { dataset: {}, classList: { toggle: noop, contains: () => false } },
    addEventListener: noop, removeEventListener: noop, querySelector: () => null, getElementById: () => null,
    createTextNode: (text: string) => { const node = { nodeType: 3, nodeValue: text }; texts.push(node); return node; },
  };
  doc.createElement = (tag: string) => fakeElement(tag, doc);
  doc.createElementNS = (_: string, tag: string) => fakeElement(tag, doc);
  doc.defaultView = { HTMLIFrameElement: class {} };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("BREAKWATER_DROP_IN", "page");
  const source = readFileSync(new URL("./Cockpit.tsx", import.meta.url), "utf8");
  const children = [...source.matchAll(/^import .* from "((?:\.|@\/components)\/[^"]+)";$/gm)].map(([, path]) => path).filter((path) => path !== "./TopBar");
  for (const path of [...children, "./AboutDialog", "@/components/dropin/CityButton"]) {
    const Nothing = () => { drawn.add(path); return null; };
    vi.doMock(path, () => ({ default: Nothing, FieldLegendHud: Nothing }));
  }
  const { default: Cockpit } = await import("./Cockpit");
  const addEventListener = (type: string, f: (e: unknown) => void) => { if (type === "click") clickListeners.push(f); };
  root = createRoot({ ...fakeElement("div", doc), addEventListener } as unknown as HTMLElement);
  await act(async () => root.render(<Cockpit />));
  first = openPanels();
  // Its console API loads on its own; the page must not go away under it.
  await vi.waitFor(() => expect(window).toHaveProperty("atlas"), { timeout: 30_000 });
}, 120_000);

afterAll(async () => {
  await act(async () => root.unmount());
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the Drop in button", () => {
  it("is on the page, on a phone above the open panels and on a computer beside the clock", () => {
    expect(drawn).toContain("@/components/dropin/CityButton");
    const source = readFileSync(new URL("./Cockpit.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/<CityButton mobile \/>\s*<MobileSheet>/);
    expect(source).toMatch(/<CityButton mobile=\{false\} \/>/);
  });
});

describe("the keys of the globe page", () => {
  beforeEach(() => act(async () => {
    closeAllPanels();
    useDropIn.setState(IDLE);
    useDesk.getState().setMode("hud");
  }));

  it("someone who left with Command mode on comes back to a plain globe", () => {
    expect(first).toEqual([]);
  });

  it("C and F do nothing; D still opens the desk", async () => {
    for (const key of ["c", "C", "f", "F"]) {
      expect(await press(key)).toBe(false);
      expect(openPanels()).toEqual([]);
    }
    expect(await press("d")).toBe(true);
    expect(useDesk.getState().mode).toBe("desk");
  });

  it("Escape leaves one thing at a time: Drop in, the field trip, the measure tool (its shape stays), the selection", async () => {
    const shape = { kind: "line" as const, points: [[0, 0], [1, 1]] as [number, number][] };
    const selection = { layer: "water" as const, id: "a" };
    await act(async () => {
      useGlobe.getState().select(selection);
      useGlobe.getState().setMeasure({ mode: "distance", shape });
      useFieldTrip.getState().start({ lon: -97, lat: 30 }, []);
      useDropIn.setState((s) => begin(s, "mouse", "/"));
    });
    const on = () => [useDropIn.getState().phase !== "idle", useFieldTrip.getState().open, useGlobe.getState().measure.mode !== "off", useGlobe.getState().selected != null];
    expect(on()).toEqual([true, true, true, true]);
    for (const left of [[false, true, true, true], [false, false, true, true], [false, false, false, true], [false, false, false, false]]) {
      await press("Escape");
      expect(on()).toEqual(left);
    }
    expect(useGlobe.getState().measure.shape).toEqual(shape);
  });

  it("Escape is the live world's own while that is open", async () => {
    await act(async () => {
      useLiveWorldSession.getState().begin({ lon: -85.7645, lat: 38.2805, radiusM: 1000 }, false);
      useGlobe.getState().select({ layer: "water", id: "a" });
    });
    await press("Escape");
    expect(useLiveWorldSession.getState().open).toBe(true);
    expect(useGlobe.getState().selected).not.toBeNull();
  });
});

describe("the globe page", () => {
  it("has the drive on it, which the link /?play=hudson starts (DriveMode.test.tsx)", () => {
    expect(drawn).toContain("@/components/globe/DriveMode");
  });

  it.each([
    ["Market report", "market"], ["Water report", "water"], ["Signals", "indicators"], ["Screener", "screener"],
    ["Releases", "releases"], ["Watchlists", "watch"], ["Space weather", "space"], ["What's here", "here"],
  ])("Reports > %s opens its panel and brings it into sight", async (label, panel) => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("no network here")));
    vi.stubGlobal("requestAnimationFrame", (f: () => void) => { f(); return 0; });
    const sought: string[] = [];
    const doc = document as unknown as { querySelector: (s: string) => unknown };
    const before = doc.querySelector;
    doc.querySelector = (s) => ({ scrollIntoView: () => { sought.push(s); } });
    try {
      await act(async () => closeAllPanels());
      await click(label);
      expect(openPanels()).toEqual([panel]);
      expect(sought).toEqual([`[data-panel="${panel}"]`]);
      // In the desk workspace the column of panels is hidden.
      await act(async () => { closeAllPanels(); useDesk.getState().setMode("desk"); useDesk.getState().setTab("notes"); });
      await click(label);
      expect(openPanels()).toEqual([panel]);
      expect([useDesk.getState().mode, useDesk.getState().tab]).toEqual(["market", "water"].includes(panel) ? ["desk", "report"] : panel === "screener" ? ["desk", "notes"] : ["hud", "notes"]);
    } finally {
      doc.querySelector = before;
      await act(async () => { closeAllPanels(); useDesk.getState().setMode("hud"); });
    }
  });

  it("Clear selection in the Tools menu lets go of what is selected", async () => {
    await act(async () => useGlobe.getState().select({ layer: "water", id: "a" }));
    await click("Clear selection");
    expect(useGlobe.getState().selected).toBeNull();
  });
});
