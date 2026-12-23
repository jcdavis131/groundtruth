import { afterEach, describe, expect, it, vi } from "vitest";
import { breakwaterOrigin, breakwaterRewrites, dropInOn, dropInPath } from "./setting";

const ORIGIN = "https://game.example.com";

describe("BREAKWATER_ORIGIN", () => {
  it("takes an https origin with no path", () => {
    expect(breakwaterOrigin(ORIGIN)).toBe(ORIGIN);
    expect(breakwaterOrigin(`${ORIGIN}/`)).toBe(ORIGIN);
    expect(breakwaterOrigin(` ${ORIGIN}\n`)).toBe(ORIGIN);
    expect(breakwaterOrigin("https://localhost:3443")).toBe("https://localhost:3443");
  });

  it.each([
    undefined,
    "",
    "   ",
    "game.example.com",
    "http://game.example.com",
    "ftp://game.example.com",
    "javascript:alert(1)",
    "//game.example.com",
    "https://",
    `${ORIGIN}/breakwater`,
    `${ORIGIN}//`,
    `${ORIGIN}?a=1`,
    `${ORIGIN}/?`,
    `${ORIGIN}#x`,
    "https://user:pass@game.example.com",
    "https://*.example.com",
    "https://:sub.example.com",
    "https://[::1]",
    "https://game.example.com https://other.example.com",
    `${ORIGIN}\\x`,
  ])("treats %j as unset", (raw) => {
    expect(breakwaterOrigin(raw)).toBeNull();
    expect(breakwaterRewrites(raw)).toEqual([]);
  });

  it("rewrites the game's two paths, and only those, to the same path on the origin", () => {
    expect(breakwaterRewrites(ORIGIN)).toEqual([
      { source: "/breakwater", destination: `${ORIGIN}/breakwater` },
      { source: "/breakwater/:path*", destination: `${ORIGIN}/breakwater/:path*` },
    ]);
  });
});

describe("next.config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  async function config(origin: string | undefined) {
    vi.stubEnv("BREAKWATER_ORIGIN", origin);
    vi.resetModules();
    return (await import("../../next.config")).default;
  }

  it("opens the page this app serves when the setting is unset or invalid, with no rewrite", async () => {
    for (const raw of [undefined, "", "http://game.example.com", `${ORIGIN}/breakwater`]) {
      const c = await config(raw);
      expect(await c.rewrites?.()).toMatchObject({ afterFiles: [], fallback: [] });
      expect(c.env).toEqual({ BREAKWATER_DROP_IN: "page" });
    }
  });

  it("gives the client a yes and never the origin", async () => {
    const c = await config(ORIGIN);
    expect(((await c.rewrites?.()) as { afterFiles: unknown[] }).afterFiles).toHaveLength(2);
    expect(c.env).toEqual({ BREAKWATER_DROP_IN: "1" });
    expect(JSON.stringify(c.env)).not.toContain("example.com");
  });

  it("serves no file of the city page in a build without it", async () => {
    const before = async (origin?: string, on?: string) => {
      vi.stubEnv("DROP_IN", on);
      return ((await (await config(origin)).rewrites?.()) as { beforeFiles: Array<{ source: string }> }).beforeFiles.map((r) => r.source);
    };
    expect(await before()).toEqual(["/city/:path+"]);
    expect(await before(undefined, "0")).toEqual(["/city/:path+"]);
    expect(await before(ORIGIN, "1")).toEqual(["/city/:path+"]);
    expect(await before(undefined, "1")).toEqual([]);
  });

  it("is off for the client unless the build said yes", () => {
    for (const v of [undefined, "", "0", ORIGIN]) {
      vi.stubEnv("BREAKWATER_DROP_IN", v);
      expect(dropInOn()).toBe(false);
    }
    for (const [v, path] of [["1", "/breakwater/"], ["page", "/drop/index.html"]]) {
      vi.stubEnv("BREAKWATER_DROP_IN", v);
      expect(dropInOn()).toBe(true);
      expect(dropInPath()).toBe(path);
    }
  });
});
