import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));

const open = async (query: Record<string, string>) => {
  const { default: Page } = await import("./page");
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve(query) }));
};

describe("/city", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("is not there unless the build has Drop in", async () => {
    for (const off of [undefined, "", "page", "1"]) {
      vi.stubEnv("BREAKWATER_DROP_IN", off);
      await expect(open({ lat: "30.27", lon: "-97.74" })).rejects.toThrow("NOT_FOUND");
    }
  });
  it("shows the city's window and a way back at once", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "city");
    const html = await open({ lat: "30.27", lon: "-97.74", ex: "7f8a90" });
    expect(html).toContain("<canvas");
    expect(html).toContain("background-color:#7f8a90");
    expect(html).toContain("Getting the city ready");
    expect(html).toMatch(/Back/);
    for (const f of ["drop.js", "core.wasm", "scout.wasm", "director.wasm"]) expect(html).toMatch(new RegExp(`<link[^>]*href="/city/${f}`));
  });
  it("offers places when the address has none", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "city");
    const html = await open({ lat: "no" });
    expect(html).not.toContain("<canvas");
    expect(html).toContain("/city?lat=30.26826&amp;lon=-97.74286");
  });
});
