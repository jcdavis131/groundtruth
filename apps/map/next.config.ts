import type { NextConfig } from "next";
import path from "node:path";
import { breakwaterOrigin, breakwaterRedirects, breakwaterRewrites, PAGE_PATH } from "./lib/dropin/setting";

// Cesium pulls @spz-loader/core (Gaussian-splat decoder with ~250 KB of
// WebAssembly inlined as a JS string) into the client bundle. Turbopack's
// production minifier rewrites that string as a template literal whose
// legacy octal escapes are illegal, so the Cesium chunk fails to parse in
// production. Splats are never used here; alias the package to a stub.
// See lib/vendor/spz-loader-stub.ts.
const SPZ_STUB = "./lib/vendor/spz-loader-stub.ts";

const nextConfig: NextConfig = {
  // "Drop in" (lib/dropin/setting.ts) opens public/drop, or the game at /breakwater when
  // BREAKWATER_ORIGIN serves one. The browser is told which, never the origin.
  env: { BREAKWATER_DROP_IN: breakwaterOrigin(process.env.BREAKWATER_ORIGIN) ? "1" : "page" },
  // /practice (typed/shared) must land on the static page; without this the
  // trailing-slash redirect strips to /practice and its relative assets 404.
  // /drop likewise, with or without BREAKWATER_ORIGIN; the query (?lat=&lon=) goes along.
  // /breakwater likewise, only with it.
  async redirects() {
    return [
      { source: "/practice", destination: "/practice/index.html", permanent: false },
      // One Santa: the tracker on the globe. Phones that saved the earlier page hold its full address.
      { source: "/santa", destination: "/?santa=1", permanent: false },
      { source: "/santa/index.html", destination: "/?santa=1", permanent: false },
      { source: "/drop", destination: PAGE_PATH, permanent: false },
      // The UI calls it the Catalogue; the document lives at /catalog.
      // Typed and shared British spellings land on the same record.
      { source: "/catalogue", destination: "/catalog", permanent: false },
      { source: "/catalogue/index.html", destination: "/catalog", permanent: false },
      ...breakwaterRedirects(process.env.BREAKWATER_ORIGIN),
    ];
  },
  async rewrites() {
    return breakwaterRewrites(process.env.BREAKWATER_ORIGIN);
  },
  // app/global-not-found.tsx: the app has three root layouts, so an unmatched
  // URL needs its own themed 404 rather than the framework's white default.
  experimental: {
    globalNotFound: true,
  },
  turbopack: {
    resolveAlias: {
      "@spz-loader/core": SPZ_STUB,
    },
  },
  // The insight PNGs (lib/insights/render/raster.ts) are drawn by resvg's
  // WebAssembly build with the vendored Geist files as its only fonts. Both
  // are read from disk at run time, relative to the project root, so nothing
  // imports them and the file tracer would leave them out of the functions
  // that serve /insights/**. These are the paths raster.ts reads; keep the
  // two in step.
  outputFileTracingIncludes: {
    "/insights/**": ["./node_modules/@resvg/resvg-wasm/index_bg.wasm", "./lib/insights/render/fonts/*.ttf"],
    // /api/catalog?op=search embeds the query with the pinned potion-base-8M, read from
    // public/embed by lib/embed/loadNode.ts (the browser fetches the same files). About 8 MB.
    "/api/catalog": ["./public/embed/**"],
  },
  webpack: (config) => {
    config.resolve = config.resolve ?? {};
    config.resolve.alias = {
      ...(config.resolve.alias ?? {}),
      "@spz-loader/core": path.resolve(process.cwd(), SPZ_STUB),
    };
    return config;
  },
  async headers() {
    // Security headers. The Atlas pulls live data from many third-party feeds
    // (aircraft, ships, quakes, tiles), so connect/img allow any HTTPS host —
    // this still blocks the dangerous vectors: http downgrade, data: exfil,
    // plugins, framing, and cross-origin form/base hijack. script-src keeps
    // 'unsafe-inline' because the Next.js App Router emits inline bootstrap
    // scripts, and 'wasm-unsafe-eval' because Cesium instantiates WebAssembly
    // to draw the globe — without it the map never renders. That keyword
    // permits WebAssembly only; plain eval() and new Function() stay blocked.
    // F6 (2026-11-15): script-src and style-src no longer carry the bare
    // https: wildcard — no script or stylesheet loads from a third-party
    // host (every bundle is self-hosted; @vercel/analytics serves from this
    // origin; next/font is build-time), so the wildcard only widened the
    // blast radius of a supply-chain injection. img-src and connect-src keep
    // https: for the tile and camera hosts (pinned by
    // security-headers.test.ts). Removing 'unsafe-inline' would need a nonce
    // migration, which forces dynamic rendering on every page — a separate
    // decision, not this change.
    const csp = (frameAncestors: string) =>
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "font-src 'self' data: https:",
        "connect-src 'self' https: wss:",
        "media-src 'self' blob: https:",
        "worker-src 'self' blob:",
        // The one frame the app embeds: NASA's ISS stream in YouTube's
        // privacy-enhanced player (components/hud/InfoPanel.tsx), shown only
        // after /api/space checks it through oEmbed.
        "frame-src 'self' https://www.youtube-nocookie.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        `frame-ancestors ${frameAncestors}`,
        "upgrade-insecure-requests",
      ].join("; ");
    // Voice control asks for the microphone on this origin, so `microphone`
    // is self rather than closed; everything else stays denied.
    const permissions =
      "camera=(), microphone=(self), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()";
    const common = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: permissions },
    ];
    // `?embed=1` on the globe page `/` is the documented iframe view (README
    // shows the embed code), so that one request may be framed; every other
    // request may not. Any other path stays unframeable even with `embed=1`,
    // or the query would let a hostile page frame (and clickjack) any route.
    // `/:path+` covers every non-root path; on `/` the two rules are exact
    // complements (`missing` vs `has`), so a request gets exactly one rule.
    const embedQuery = [{ type: "query" as const, key: "embed", value: "1" }];
    const deny = [
      { key: "Content-Security-Policy", value: csp("'none'") },
      { key: "X-Frame-Options", value: "DENY" },
      ...common,
    ];
    return [
      // The embedder's weights (public/embed/<model>-<commit8>/, lib/embed/pins.ts) carry their
      // pin in the path, and the loader checks each file's sha256, so they never change in place.
      // public/ defaults to max-age=0; these may be cached for good.
      {
        source: "/embed/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      { source: "/:path+", headers: deny },
      { source: "/", missing: embedQuery, headers: deny },
      {
        source: "/",
        has: embedQuery,
        // No X-Frame-Options here: it has no "any origin" value, and
        // frame-ancestors is the control browsers honour when both are set.
        headers: [{ key: "Content-Security-Policy", value: csp("https:") }, ...common],
      },
    ];
  }
};

export default nextConfig;
