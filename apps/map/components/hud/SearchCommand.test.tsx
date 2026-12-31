// Place search asks OpenStreetMap Nominatim, whose usage policy forbids
// auto-complete, so the palette may ask /api/geocode only when told to: typing
// sends nothing, Enter (or picking the row) sends one request.
//
// The palette runs under the real React client, so its effects and timers run.
// Its command menu and dialog are stand-ins that record what they are handed,
// and Enter picks the row cmdk would have highlighted: the first one on screen
// when the text last changed. The few DOM calls React makes go to `fakeElement`.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerRenderer, unregisterRenderer } from "@/lib/globe/registry";
import { flyTo } from "@/lib/globe/camera";
import { useGlobe } from "@/lib/store/globe";
import { useDesk } from "@/lib/desk/store";
import { isMobileViewport } from "@/lib/hooks/useIsMobile";
import { LAYERS } from "@/lib/layers";
import { panelInSight } from "@/lib/mobile/store";
import { openHere } from "@/lib/whatshere/here";
import SearchCommand, { layersNamed, type GeocodeHit } from "./SearchCommand";

interface Row {
  value: string;
  onSelect: () => void;
  children: ReactNode;
}

const ui = vi.hoisted(() => ({
  text: "",
  edit: (() => {}) as (text: string) => void,
  close: () => {},
  rows: [] as unknown[],
  keyDown: undefined as undefined | ((e: { key: string; repeat: boolean; preventDefault: () => void }) => void),
}));

vi.mock("@/components/ui/command", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  return {
    Command: ({ onKeyDown, children }: { onKeyDown?: typeof ui.keyDown; children?: ReactNode }) => {
      ui.rows = [];
      ui.keyDown = onKeyDown;
      return children;
    },
    CommandInput: (p: { value: string; onValueChange: (text: string) => void }) => {
      ui.text = p.value;
      ui.edit = p.onValueChange;
      return null;
    },
    CommandItem: (p: Row) => {
      ui.rows.push(p);
      return null;
    },
    CommandEmpty: () => null,
    CommandGroup: Pass,
    CommandList: Pass,
  };
});
vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => children;
  return {
    Dialog: ({ open, onOpenChange, children }: { open: boolean; onOpenChange: (open: boolean) => void; children?: ReactNode }) => {
      ui.close = () => onOpenChange(false);
      return open ? children : null;
    },
    DialogContent: Pass,
    DialogDescription: () => null,
    DialogHeader: () => null,
    DialogTitle: () => null,
  };
});
vi.mock("@/lib/globe/camera", async (load) => ({ ...(await load<typeof import("@/lib/globe/camera")>()), flyTo: vi.fn() }));
// What a chosen city opens: the stand-in window has no matchMedia or animation frame, and the stand-in fetch refuses the record's addresses.
vi.mock("@/lib/whatshere/here", async (load) => ({ ...(await load<typeof import("@/lib/whatshere/here")>()), openHere: vi.fn() }));
vi.mock("@/lib/mobile/store", async (load) => ({ ...(await load<typeof import("@/lib/mobile/store")>()), panelInSight: vi.fn() }));
vi.mock("@/lib/hooks/useIsMobile", async (load) => ({ ...(await load<typeof import("@/lib/hooks/useIsMobile")>()), isMobileViewport: vi.fn(() => false) }));

/** The least an element needs to be for React to mount into it and set text on it. */
function fakeElement(tag: string, doc: object) {
  const noop = () => {};
  return {
    nodeType: 1, nodeName: tag, tagName: tag, namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: doc,
    textContent: "", style: {}, attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string) { this.attrs[k] = v; },
    addEventListener: noop, removeEventListener: noop, removeAttribute: noop,
    appendChild: noop, insertBefore: noop, removeChild: noop,
  };
}

let root: Root;
let made: ReturnType<typeof fakeElement>[];
let highlighted: string | undefined;
let asked: Array<{ q: string; signal: AbortSignal; answer: (hits: GeocodeHit[]) => Promise<void> }>;
let catalogAsked: string[];

const hit = (name: string, type = "city"): GeocodeHit => ({ name, lat: 30.27, lon: -97.74, type });
const json = (data: unknown) => new Response(JSON.stringify({ data }));
const rows = () => ui.rows as Row[];
const label = (r: Row) => renderToStaticMarkup(<>{r.children}</>).replace(/<[^>]*>/g, "");
const labels = () => rows().map(label);
const status = () => made.findLast((e) => e.attrs.role === "status")?.textContent;
const wait = (ms = 1000) => act(() => vi.advanceTimersByTimeAsync(ms));

async function setText(text: string) {
  await act(async () => ui.edit(text));
  highlighted = rows()[0]?.value;
}

/** One letter at a time, pausing after each for longer than any of the palette's typing timers. */
async function type(text: string) {
  for (const letter of text) {
    await setText(ui.text + letter);
    await wait();
  }
}

/** As cmdk does it: the palette's own key handler first, then the highlighted row unless that prevented it. */
const enter = (repeat = false) =>
  act(async () => {
    let prevented = false;
    ui.keyDown?.({ key: "Enter", repeat, preventDefault: () => (prevented = true) });
    if (!prevented) rows().find((r) => r.value === highlighted)!.onSelect();
  });
const open = (seed?: string, asks?: boolean) => act(async () => useGlobe.getState().setSearchOpen(true, seed, asks));

beforeEach(async () => {
  vi.useFakeTimers();
  asked = [];
  catalogAsked = [];
  made = [];
  const doc: Record<string, unknown> = { nodeType: 9, activeElement: null, addEventListener: () => {}, querySelector: () => null };
  doc.createElement = (tag: string) => {
    const e = fakeElement(tag, doc);
    made.push(e);
    return e;
  };
  doc.createTextNode = (text: string) => ({ nodeType: 3, nodeValue: text });
  doc.defaultView = { HTMLIFrameElement: class {} };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { location: { search: "" }, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const u = new URL(url, "http://localhost");
    const q = u.searchParams.get("q")!;
    if (u.pathname === "/api/geocode") {
      // Answers when told to, even after an abort: the palette must not lean on fetch to drop a late answer.
      return new Promise<Response>((resolve) => {
        asked.push({ q, signal: init!.signal!, answer: (hits) => act(async () => resolve(json(hits))) });
      });
    }
    if (u.pathname === "/api/catalog") {
      catalogAsked.push(q);
      return Promise.resolve(json({ hits: [{ id: "a-card", title: "A catalogue card", layer: "none", score: 0.5 }] }));
    }
    return Promise.reject(new Error(`unexpected request: ${url}`));
  });
  root = createRoot(fakeElement("div", doc) as unknown as HTMLElement);
  await act(async () => root.render(<SearchCommand />));
});

afterEach(async () => {
  await act(async () => useGlobe.getState().setSearchOpen(false));
  await act(async () => root.unmount());
  for (const mock of [flyTo, openHere, panelInSight, isMobileViewport]) vi.mocked(mock).mockClear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("place search in the palette", () => {
  it("typing alone sends no place request, while the catalogue still answers", async () => {
    await open();
    await type("austin");
    expect(asked).toEqual([]);
    expect(catalogAsked).toContain("austin");
    expect(labels().some((l) => l.includes("A catalogue card"))).toBe(true);
  });

  it("Enter sends exactly one place request, for the text typed", async () => {
    await open();
    await type("austin");
    await enter();
    expect(asked.map((r) => r.q)).toEqual(["austin"]);
    await enter(); // still waiting: not a second request
    await wait(5000);
    expect(asked).toHaveLength(1);
  });

  it("a trailing space, as phone keyboards add, does not hand Enter to another row", async () => {
    await open();
    await type("austin ");
    await enter();
    expect(asked.map((r) => r.q)).toEqual(["austin"]);
  });

  it("says it is searching, then what came back, and a place row flies there without asking again", async () => {
    await open();
    await type("austin");
    await enter();
    expect(status()).toBe("Searching places for austin");
    await asked[0].answer([hit("Austin, Texas"), hit("Austin, Minnesota")]);
    expect(status()).toBe("2 places found for austin");
    await act(async () => rows().find((r) => r.value.startsWith("place:0:"))!.onSelect());
    expect(flyTo).toHaveBeenCalledTimes(1);
    expect(asked).toHaveLength(1);
  });

  it("says when no places came back, and Enter asks again", async () => {
    await open();
    await type("zzzz");
    await enter();
    await asked[0].answer([]);
    expect(status()).toBe("No places came back for zzzz");
    await enter();
    expect(asked).toHaveLength(2);
  });

  it("holding Enter down is one ask, however fast the answers come", async () => {
    await open();
    await type("zzzz");
    await enter();
    await asked[0].answer([]);
    await enter(true);
    await enter(true);
    expect(asked).toHaveLength(1);
  });

  it("tells a screen reader that Enter searches places, unless Enter would open an object", async () => {
    await open();
    await type("au");
    expect(status()).toBe("");
    await type("s");
    expect(status()).toBe("Press Enter to search places");
  });

  it("an answer moves the highlight from the asking row to the first place, and from nowhere else", async () => {
    const first = { dispatchEvent: vi.fn(), scrollIntoView: vi.fn() };
    let onAskingRow = true;
    vi.stubGlobal("PointerEvent", Event);
    (document as unknown as { querySelector: (s: string) => unknown }).querySelector = (selector) =>
      selector.includes('"place-search"') ? (onAskingRow ? {} : null) : selector.includes('"place:0:"') ? first : null;
    await open();
    await type("aus");
    await enter();
    await asked[0].answer([hit("Austin, Texas")]);
    expect(first.dispatchEvent.mock.calls.map(([e]) => e.type)).toEqual(["pointermove"]);
    expect(first.scrollIntoView).toHaveBeenCalledTimes(1);
    onAskingRow = false;
    await type("t");
    await enter();
    await asked[1].answer([hit("Austin, Texas")]);
    expect(first.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it("typing on aborts the request, and its late answer never replaces a newer one", async () => {
    await open();
    await type("aus");
    await enter();
    await type("t");
    expect(asked[0].signal.aborted).toBe(true);
    await enter();
    await asked[1].answer([hit("Newer")]);
    await asked[0].answer([hit("Older")]);
    expect(labels().filter((l) => /Newer|Older/.test(l))).toEqual(["Newercity"]);
    expect(asked).toHaveLength(2);
  });

  it("typing away and back does not ask again by itself", async () => {
    await open();
    await type("austi");
    await enter();
    await type("n");
    await setText("austi");
    await wait();
    expect(asked).toHaveLength(1);
  });

  it("closing the palette aborts the request", async () => {
    await open();
    await type("austin");
    await enter();
    await act(async () => ui.close());
    expect(asked[0].signal.aborted).toBe(true);
  });

  it("a loaded object that matches keeps Enter for itself", async () => {
    const feature = { properties: { layer: "aircraft", id: "abc123", name: "AUSTIN1", kind: "" } };
    registerRenderer("aircraft", { show: true, features: () => [feature], getFeature: () => undefined } as never);
    try {
      await open();
      await type("austin");
      expect(highlighted).toBe("aircraft:abc123");
      expect(status()).toBe("");
      await enter();
      expect(asked).toEqual([]);
    } finally {
      unregisterRenderer("aircraft");
    }
  });
});

describe("a chosen place", () => {
  const mode = useDesk.getState().mode;
  afterEach(() => useDesk.setState({ mode }));

  async function choose(type: string) {
    await open();
    await setText("austin");
    await enter();
    await asked[0].answer([hit("Austin, Texas", type)]);
    await act(async () => rows().find((r) => r.value.startsWith("place:0:"))!.onSelect());
    expect(flyTo).toHaveBeenCalledTimes(1);
    expect(useGlobe.getState().searchOpen).toBe(false);
  }

  it.each(["city", "town", "village", "municipality"])("a %s opens its record, in sight", async (type) => {
    await choose(type);
    expect(vi.mocked(openHere).mock.calls).toEqual([[-97.74, 30.27]]);
    expect(vi.mocked(panelInSight).mock.calls).toEqual([["here"]]);
  });

  it("a county is flown to, with no record of its middle", async () => {
    await choose("county");
    expect(openHere).not.toHaveBeenCalled();
    expect(panelInSight).not.toHaveBeenCalled();
  });

  it("in the desk workspace a city is flown to only", async () => {
    useDesk.setState({ mode: "desk" });
    await choose("city");
    expect(openHere).not.toHaveBeenCalled();
    expect(panelInSight).not.toHaveBeenCalled();
  });
});

describe("what stands first", () => {
  beforeEach(() => { vi.stubEnv("BREAKWATER_DROP_IN", "page"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("an empty search offers What's here, Drop in, Home view and the clock, and no layer", async () => {
    await open();
    expect(labels().map((l) => l.split(/[ :(]/).slice(0, 2).join(" "))).toEqual(["What&#x27;s here", "Drop in", "Home view", "Mission clock"]);
  });

  it("the places found stand right under the asking row, before the catalogue, each with its way in", async () => {
    await open();
    await type("chicago, illinois");
    await enter();
    await asked[0].answer([hit("Chicago, Illinois"), hit("Chicago, Zulia")]);
    expect(labels().slice(0, 6)).toEqual([
      "Search places for “chicago, illinois”", "Chicago, Illinoiscity", "Drop in at Chicago", "Chicago, Zuliacity", "Drop in at Chicago", "A catalogue cardcatalogue · 0.50",
    ]);
  });

  it("a layer can be switched once its name is typed, and not before", async () => {
    await open();
    await type("earthquakes");
    const row = rows().find((r) => r.value.startsWith("cmd:toggle:earthquakes"))!;
    const was = useGlobe.getState().layers.earthquakes;
    await act(async () => row.onSelect());
    expect(useGlobe.getState().layers.earthquakes).toBe(!was);
    await act(async () => useGlobe.getState().setLayer("earthquakes", was));
    expect(useGlobe.getState().searchOpen).toBe(false);
  });

  it("every layer is found by its whole name, a part of it or its words in any order, and a place finds none", () => {
    for (const l of LAYERS) expect(layersNamed(l.label), l.label).toContain(l);
    expect(layersNamed("EARTHQ").map((l) => l.id)).toEqual(["earthquakes"]);
    for (const q of ["", "  ", "ea", "austin, texas", "chicago, illinois", "earthquakes chicago"]) expect(layersNamed(q), q).toEqual([]);
  });
});

describe("text handed over by the front door", () => {
  it("Enter or a chip there has already asked: one request", async () => {
    await open("Austin, Texas", true);
    await wait();
    expect(asked.map((r) => r.q)).toEqual(["Austin, Texas"]);
  });

  it("a palette mounted again (phone to desktop layout) does not ask the same thing again", async () => {
    await open("Austin, Texas", true);
    await act(async () => root.render(<SearchCommand key="other layout" />));
    await wait();
    expect(asked).toHaveLength(1);
  });

  it("a tap that only opens the palette has not: none", async () => {
    await open("austin");
    await wait();
    expect(ui.text).toBe("austin");
    expect(asked).toEqual([]);
  });
});
