import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyLink, copyShareLink, useLinkNotice } from "@/lib/globe/share";
import LinkNotice from "./LinkNotice";

const LINK = "https://www.arxiviq.com/?at=30.27,-97.74";
const writeText = vi.fn();

/** The notice as it is now: static markup reads a store's first state. */
function drawn() {
  Object.assign(useLinkNotice.getInitialState(), useLinkNotice.getState());
  return renderToStaticMarkup(<LinkNotice />);
}

describe("the message after Share", () => {
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.stubGlobal("window", { location: { origin: "https://www.arxiviq.com", pathname: "/", search: "" } });
    useLinkNotice.setState({ notice: null });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is a region a screen reader knows before anything is said in it", () => {
    expect(drawn()).toMatch(/^<div role="status"[^>]*><\/div>$/);
    // Once, for phones and computers alike.
    expect(readFileSync(new URL("./Cockpit.tsx", import.meta.url), "utf8").match(/<LinkNotice \/>/g)).toHaveLength(1);
  });

  it("says that the link was copied", async () => {
    const url = await copyShareLink();
    expect(writeText.mock.calls).toEqual([[url]]);
    expect(drawn()).toContain("Link copied.");
  });

  it("shows the link itself where the browser keeps the clipboard shut, until it is closed", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const url = await copyShareLink();
    const html = drawn();
    expect(html).not.toContain("Link copied");
    expect(html).toContain(`value="${url.replace(/&/g, "&amp;")}"`);
    expect(html).toMatch(/aria-label="Close" class="[^"]*size-11/);
  });

  it("does so for a place's own link too, and for a browser without a clipboard", async () => {
    expect(await copyLink(LINK)).toBe(true);
    expect(useLinkNotice.getState().notice).toBeNull();
    vi.stubGlobal("navigator", {});
    expect(await copyLink(LINK)).toBe(false);
    expect(drawn()).toContain(`value="${LINK}"`);
  });
});
