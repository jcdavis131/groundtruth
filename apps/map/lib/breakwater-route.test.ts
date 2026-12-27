// @vitest-environment node
// The separate game behind BREAKWATER_ORIGIN. Next takes the slash off /breakwater/, and at /breakwater the
// game's "./main.js" means /main.js, which is not there. An origin that puts the slash back made it a loop.
import { getRedirectUrl, getRewrittenUrl, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropInPath } from "./dropin/setting";

const site = "https://map.example";
const ORIGIN = "https://game.example.com";

async function open(path: string, origin: string | undefined) {
  vi.stubEnv("BREAKWATER_ORIGIN", origin);
  vi.resetModules();
  const { default: nextConfig } = await import("../next.config");
  return unstable_getResponseFromNextConfig({ url: site + path, nextConfig });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the game's address", () => {
  it("is a file, so that the page's relative links stay under /breakwater/", () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    expect(dropInPath()).not.toMatch(/\/$/);
    expect(new URL("./main.js", site + dropInPath()).pathname).toBe("/breakwater/main.js");
  });

  it("goes straight to the origin, at the same path and with the place", async () => {
    vi.stubEnv("BREAKWATER_DROP_IN", "1");
    const reply = await open(`${dropInPath()}?lat=30.27&lon=-97.74`, ORIGIN);
    expect(getRedirectUrl(reply)).toBeNull();
    expect(getRewrittenUrl(reply)).toBe(`${ORIGIN}/breakwater/index.html?lat=30.27&lon=-97.74`);
  });

  it("is where the short address leads, for now and not for good, with the place", async () => {
    const reply = await open("/breakwater?lat=30.27&lon=-97.74", ORIGIN);
    expect(reply.status).toBe(307);
    expect(getRedirectUrl(reply)).toBe(`${site}/breakwater/index.html?lat=30.27&lon=-97.74`);
  });

  it("leaves the game's files alone", async () => {
    for (const path of ["/breakwater/main.js", "/breakwater/look/game.wasm"]) {
      const reply = await open(path, ORIGIN);
      expect(getRedirectUrl(reply), path).toBeNull();
      expect(getRewrittenUrl(reply), path).toBe(ORIGIN + path);
    }
  });

  it.each([undefined, "", "http://game.example.com"])("does not exist when the setting is %j", async (origin) => {
    for (const path of ["/breakwater", "/breakwater/index.html"]) {
      const reply = await open(path, origin);
      expect(getRedirectUrl(reply), path).toBeNull();
      expect(getRewrittenUrl(reply), path).toBeNull();
    }
  });
});
