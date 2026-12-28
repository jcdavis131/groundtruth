// Route/rewrite verifier (cheat-sheet §14, Prompt 1 in
// ~/workspace/cheat-sheet-upgrades-2026-12-27/groundtruth/PROMPT.md).
//
// Pure checks over the same redirect/rewrite objects next.config.ts builds —
// verify.test.ts imports the real config, so there is no transcribed copy to
// drift. The bug class this guards: Next strips the trailing slash, so a
// static folder page reached as "/practice" resolves its relative assets
// against "/" and they 404; the browser must land on "…/index.html" named
// in full. Serving-repo/live state is NOT checked here — that stays a
// deployment observation, never inferred from this file.

export interface RedirectRule {
  source: string;
  destination: string;
  permanent?: boolean;
}

export interface RewriteRule {
  source: string;
  destination: string;
}

export interface StaticPage {
  /** The URL the browser ends on, e.g. "/practice/index.html". */
  path: string;
  /** Asset references as written in the page (relative ones are checked). */
  assets: string[];
}

export interface RouteConfigShape {
  redirects?: RedirectRule[];
  // Next allows a flat array or the phased object form; both are checked.
  rewrites?:
    | RewriteRule[]
    | { beforeFiles?: RewriteRule[]; afterFiles?: RewriteRule[]; fallback?: RewriteRule[] };
  staticPages?: StaticPage[];
}

export type FindingLevel = "ok" | "warn" | "fail";

export interface Finding {
  level: FindingLevel;
  code: string;
  detail: string;
}

export interface VerifyResult {
  findings: Finding[];
  pass: boolean;
  counts: Record<FindingLevel, number>;
}

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain",
  ".ttf": "font/ttf",
};

export function mimeFor(path: string): string | null {
  const m = /(\.[a-z0-9]+)(?:\?.*)?$/i.exec(path || "");
  return m ? (MIME[m[1].toLowerCase()] ?? null) : null;
}

/** How a browser resolves a relative asset against the page URL. */
export function resolveAsset(pagePath: string, asset: string): string {
  return new URL(asset, "https://arxiviq.com" + pagePath).pathname;
}

export function isRelativeAsset(a: string): boolean {
  return !/^(https?:)?\/\//.test(a) && !a.startsWith("/") && !a.startsWith("data:");
}

// Routes that have moved before: a permanent (308) redirect is cached hard
// by browsers, so moving them again strands anyone who visited.
const MOVED_BEFORE = /practice|drop|breakwater|santa/;

export function verifyRoutes(config: RouteConfigShape): VerifyResult {
  const findings: Finding[] = [];
  const ok = (code: string, detail: string) => findings.push({ level: "ok", code, detail });
  const fail = (code: string, detail: string) => findings.push({ level: "fail", code, detail });
  const warn = (code: string, detail: string) => findings.push({ level: "warn", code, detail });
  const redirects = config.redirects ?? [];
  const rewrites = Array.isArray(config.rewrites)
    ? config.rewrites
    : [
        ...(config.rewrites?.beforeFiles ?? []),
        ...(config.rewrites?.afterFiles ?? []),
        ...(config.rewrites?.fallback ?? []),
      ];
  const pages = config.staticPages ?? [];

  for (const r of redirects) {
    if (r.source.endsWith("/") && r.source !== "/")
      warn("trailing-slash-source", `${r.source}: Next strips trailing slash; source may never match as written`);
    if (r.destination.startsWith("http"))
      warn("external-redirect", `${r.source} -> external ${r.destination}: confirm intended, leaks destination`);
    // Static folder pages must be named in full, else relative assets break.
    const destPath = r.destination.split("?")[0];
    const folderPage = pages.find(
      (p) => destPath === p.path.replace(/\/index\.html$/, "") || destPath === p.path,
    );
    if (folderPage && !destPath.endsWith("/index.html") && !destPath.endsWith("/"))
      fail(
        "relative-assets-404",
        `${r.source} -> ${r.destination}: relative assets resolve to parent (e.g. ${resolveAsset(destPath, "app.js")})`,
      );
    else if (folderPage)
      ok("named-in-full", `${r.source} -> ${r.destination}: relative assets stay under the folder`);
    if (r.permanent === true && MOVED_BEFORE.test(r.source))
      warn(
        "permanent-redirect",
        `${r.source}: permanent (308) is cached hard; these routes have moved before — prefer permanent:false`,
      );
  }

  for (const rw of rewrites) {
    // A rewrite destination is a pattern: * ( ) in an origin mean something else.
    const dest = rw.destination;
    if (/^https?:\/\/[^/]*[*()]/.test(dest))
      fail("rewrite-pattern-injection", `${rw.source} -> ${dest}: pattern chars in origin`);
    if (dest.startsWith("http") && !dest.startsWith("https://"))
      fail("rewrite-not-https", `${rw.source} -> ${dest}: plain http origin`);
    if (
      rw.source.includes(":path*") &&
      !rw.destination.includes(":path*") &&
      !rw.destination.endsWith(rw.source.replace("/:path*", ""))
    )
      warn("rewrite-path-drop", `${rw.source} -> ${dest}: subpath may be dropped`);
    else ok("rewrite-shape", `${rw.source} -> ${dest.replace(/^https:\/\/[^/]+/, "https://<origin>")}`);
  }

  for (const p of pages) {
    for (const a of p.assets) {
      if (!isRelativeAsset(a)) continue;
      const resolved = resolveAsset(p.path, a);
      const folder = p.path.replace(/[^/]*$/, "");
      if (!resolved.startsWith(folder))
        fail("asset-escapes-folder", `${p.path} + ${a} -> ${resolved} (outside ${folder})`);
      if (!mimeFor(a))
        fail("unknown-mime", `${a}: no known MIME — server may serve octet-stream; wasm/js will refuse to execute`);
    }
    if (p.assets.some((a) => a.endsWith(".wasm")) && mimeFor("x.wasm") !== "application/wasm")
      fail("wasm-mime", ".wasm must be application/wasm for streaming instantiation");
  }

  // Duplicate sources: first match wins in Next; the later rule is dead.
  for (const [label, list] of [
    ["redirect", redirects],
    ["rewrite", rewrites],
  ] as const) {
    const seen = new Set<string>();
    for (const r of list) {
      if (seen.has(r.source)) fail("duplicate-source", `${r.source}: duplicate ${label}, later one is unreachable`);
      seen.add(r.source);
    }
  }

  // Same source in both lists is legal Next (redirects run first) — e.g.
  // /breakwater redirect + rewrite — but it must be intentional, so surface
  // it rather than silently pass.
  for (const r of redirects)
    if (rewrites.some((w) => w.source === r.source))
      warn(
        "redirect+rewrite-same-source",
        `${r.source}: redirect fires first (-> ${r.destination}), rewrite then proxies it — confirm that chain is intended`,
      );

  const counts: Record<FindingLevel, number> = { ok: 0, warn: 0, fail: 0 };
  for (const f of findings) counts[f.level]++;
  return { findings, pass: counts.fail === 0, counts };
}
