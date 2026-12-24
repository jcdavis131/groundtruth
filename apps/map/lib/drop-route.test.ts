// @vitest-environment node
// www.arxiviq.com/drop is typed and shared by hand. Without a redirect it was served without its styles and
// program: at /drop the page's "./main.js" means /main.js, which is not there.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getRedirectUrl, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import config from "../next.config";
import { PAGE_PATH } from "./dropin/setting";

const site = "https://map.example";
const open = (path: string) => unstable_getResponseFromNextConfig({ url: site + path, nextConfig: config });

describe("the short address /drop", () => {
  it("redirects to the page, for now and not for good", async () => {
    expect(await config.redirects?.()).toContainEqual({ source: "/drop", destination: "/drop/index.html", permanent: false });
    const reply = await open("/drop");
    expect(reply.status).toBe(307);
    expect(getRedirectUrl(reply)).toBe(site + PAGE_PATH);
  });

  it("keeps the place that was asked for", async () => {
    const reply = await open("/drop?lat=30.27&lon=-97.74");
    expect(getRedirectUrl(reply)).toBe(`${site}/drop/index.html?lat=30.27&lon=-97.74`);
  });

  it("leaves the page itself and its files alone", async () => {
    for (const path of [PAGE_PATH, `${PAGE_PATH}?lat=30.27&lon=-97.74`, "/drop/main.js", "/drop/drop.wasm"]) {
      expect(getRedirectUrl(await open(path)), path).toBeNull();
    }
  });

  it("ends where the page's relative links find their files", () => {
    const html = readFileSync(join(__dirname, "../public", PAGE_PATH), "utf8");
    const links = [...html.matchAll(/(?:from |href=|src=)"(\.\/[^"]+)"/g)].map((m) => m[1]);
    expect(links).toEqual(expect.arrayContaining(["./main.js", "./style.css"]));
    for (const link of links) expect(existsSync(join(__dirname, "../public", new URL(link, site + PAGE_PATH).pathname)), link).toBe(true);
  });
});
