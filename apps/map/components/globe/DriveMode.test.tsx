// The link /?play=hudson is the only way into the drive on the globe, so it is held here. The link is read
// in an effect: the component runs under the real React client, before the globe is up, and the few DOM
// calls React makes go to `fakeElement`.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDrive } from "@/lib/store/drive";
import DriveMode from "./DriveMode";

const noop = () => {};
function fakeElement(tag: string, doc: object) {
  return {
    nodeType: 1, nodeName: tag, tagName: tag, namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: doc, style: {},
    setAttribute: noop, removeAttribute: noop, addEventListener: noop, removeEventListener: noop,
    appendChild: noop, insertBefore: noop, removeChild: noop,
  };
}

let root: Root;
let address: URL;

async function open(path: string) {
  address = new URL(path, "https://map.test");
  vi.stubGlobal("location", address);
  await act(async () => root.render(<DriveMode />));
}

beforeEach(() => {
  const doc: Record<string, unknown> = {
    nodeType: 9, activeElement: null, addEventListener: noop, removeEventListener: noop, createTextNode: (text: string) => ({ nodeType: 3, nodeValue: text }),
  };
  doc.createElement = (tag: string) => fakeElement(tag, doc);
  doc.createElementNS = (_: string, tag: string) => fakeElement(tag, doc);
  doc.defaultView = { HTMLIFrameElement: class {} };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", {});
  vi.stubGlobal("history", { state: null, replaceState: (_: unknown, __: string, url: URL) => { address.href = url.href; } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(fakeElement("div", doc) as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  useDrive.getState().stop();
  vi.unstubAllGlobals();
});

describe("the link /?play=hudson", () => {
  it("starts the drive, in Hudson: the address keeps the link, and Exit takes it out and leaves the rest", async () => {
    await open("/?play=hudson&lens=water");
    expect(useDrive.getState().active).toBe(true);
    // Any other scene than Hudson takes the link out.
    expect(Object.fromEntries(address.searchParams)).toEqual({ play: "hudson", lens: "water" });
    await act(async () => useDrive.getState().stop());
    expect(useDrive.getState().active).toBe(false);
    expect(address.search).toBe("?lens=water");
  });

  it.each(["/", "/?play=1", "/?play=command", "/?lens=water"])("nothing else does: %s", async (path) => {
    await open(path);
    expect(useDrive.getState().active).toBe(false);
    expect(address.href).toBe(new URL(path, "https://map.test").href);
  });
});
