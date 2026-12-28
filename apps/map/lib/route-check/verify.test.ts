// @vitest-environment node
// The verifier is fed the same objects next.config.ts builds (imported, not
// transcribed), and the static pages' assets are read from public/ on disk,
// so this test drifts only when the real config or pages change — which is
// the point. The counterexample strips index.html and must FAIL.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../../next.config";
import { isRelativeAsset, mimeFor, resolveAsset, verifyRoutes, type StaticPage } from "./verify";

const root = join(__dirname, "..", "..");

/** Relative src/href references as written in a public folder page. */
function pageAssets(folder: string): string[] {
  const html = readFileSync(join(root, "public", folder, "index.html"), "utf8");
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  return [...new Set(refs.filter(isRelativeAsset))];
}

function staticPages(): StaticPage[] {
  return [
    { path: "/practice/index.html", assets: pageAssets("practice") },
    {
      path: "/drop/index.html",
      // drop.wasm is loaded by JS, not named in the HTML; take it from disk.
      assets: [...pageAssets("drop"), ...readdirSync(join(root, "public/drop")).filter((f) => f.endsWith(".wasm"))],
    },
    // The game is served by BREAKWATER_ORIGIN, not from public/; its page's
    // relative links are the ones lib/breakwater-route.test.ts pins.
    { path: "/breakwater/index.html", assets: ["./main.js", "./style.css"] },
  ];
}

async function realConfig(origin: string | undefined) {
  vi.stubEnv("BREAKWATER_ORIGIN", origin);
  return {
    redirects: (await config.redirects?.()) ?? [],
    rewrites: (await config.rewrites?.()) ?? [],
    staticPages: staticPages(),
  };
}

afterEach(() => vi.unstubAllEnvs());

describe("verifyRoutes on the real next.config", () => {
  it("passes with no BREAKWATER_ORIGIN (the /drop page build)", async () => {
    const result = verifyRoutes(await realConfig(undefined));
    expect(result.findings.filter((f) => f.level === "fail")).toEqual([]);
    expect(result.pass).toBe(true);
  });

  it("passes with BREAKWATER_ORIGIN set, surfacing the /breakwater chain as a warning", async () => {
    const result = verifyRoutes(await realConfig("https://game.example.com"));
    expect(result.findings.filter((f) => f.level === "fail")).toEqual([]);
    expect(result.pass).toBe(true);
    // Redirect /breakwater -> /breakwater/index.html, then the rewrite
    // proxies that path to the origin. Legal, intentional, and surfaced.
    expect(result.findings).toContainEqual(
      expect.objectContaining({ level: "warn", code: "redirect+rewrite-same-source" }),
    );
    // The origin is redacted in findings; it must never reach the browser.
    expect(JSON.stringify(result.findings)).not.toContain("game.example.com");
  });

  it("counterexample: stripping index.html FAILS with relative-assets-404", async () => {
    const real = await realConfig(undefined);
    const broken = {
      ...real,
      redirects: real.redirects.map((r) =>
        r.source === "/practice" ? { ...r, destination: "/practice" } : r,
      ),
    };
    const result = verifyRoutes(broken);
    expect(result.pass).toBe(false);
    expect(result.findings).toContainEqual(
      expect.objectContaining({ level: "fail", code: "relative-assets-404" }),
    );
  });
});

describe("verifyRoutes rules", () => {
  it("fails pattern characters and plain http in a rewrite origin", () => {
    const result = verifyRoutes({
      rewrites: [
        { source: "/a", destination: "https://*.example.com/a" },
        { source: "/b", destination: "http://game.example.com/b" },
      ],
    });
    expect(result.findings.map((f) => f.code)).toContain("rewrite-pattern-injection");
    expect(result.findings.map((f) => f.code)).toContain("rewrite-not-https");
    expect(result.pass).toBe(false);
  });

  it("fails duplicate sources and unknown asset MIME", () => {
    const result = verifyRoutes({
      redirects: [
        { source: "/drop", destination: "/drop/index.html", permanent: false },
        { source: "/drop", destination: "/drop/index.html", permanent: false },
      ],
      staticPages: [{ path: "/drop/index.html", assets: ["drop.wasm", "mystery.xyz"] }],
    });
    expect(result.findings.map((f) => f.code)).toContain("duplicate-source");
    expect(result.findings.map((f) => f.code)).toContain("unknown-mime");
  });

  it("warns on a permanent redirect for a route that has moved before", () => {
    const result = verifyRoutes({
      redirects: [{ source: "/santa", destination: "/?santa=1", permanent: true }],
    });
    expect(result.findings).toContainEqual(
      expect.objectContaining({ level: "warn", code: "permanent-redirect" }),
    );
    expect(result.pass).toBe(true);
  });

  it("resolves relative assets the way a browser does", () => {
    expect(resolveAsset("/practice", "app.js")).toBe("/app.js");
    expect(resolveAsset("/practice/index.html", "app.js")).toBe("/practice/app.js");
    expect(resolveAsset("/drop/index.html", "./style.css")).toBe("/drop/style.css");
    expect(mimeFor("drop.wasm")).toBe("application/wasm");
    expect(mimeFor("page.html?x=1")).toBe("text/html");
    expect(mimeFor("no-extension")).toBeNull();
  });
});
