// @vitest-environment node
// Successor to document-routes-preservation (2026-12-31): that contract
// froze the top sitemap; this one freezes the shards beneath it. Every
// shard entry must be a bare document address — /place/<fips>,
// /metro/<cbsa>, /state/<usps> — never a brief or compare URL, and
// robots.txt must enumerate exactly the shards generateSitemaps produces.
// A brief listed in a shard teaches crawlers to distrust the file; a shard
// robots.txt omits is published and never fetched.
import { describe, expect, it } from "vitest";
import placeSitemap, { generateSitemaps } from "../app/(docs)/place/sitemap";
import metroSitemap from "../app/(docs)/metro/sitemap";
import stateSitemap from "../app/(docs)/state/sitemap";
import robots from "../app/robots";

const paths = (entries: Array<{ url: string }>) =>
  entries.map((entry) => new URL(entry.url).pathname);

async function allPlacePaths(): Promise<string[]> {
  const shards = await generateSitemaps();
  const perShard = await Promise.all(
    shards.map((shard) => placeSitemap({ id: Promise.resolve(String(shard.id)) })),
  );
  return perShard.flatMap(paths);
}

describe("sitemap shard preservation", () => {
  it("lists only bare county documents in every place shard", async () => {
    const all = await allPlacePaths();
    expect(all.length).toBeGreaterThan(0);
    for (const path of all) expect(path).toMatch(/^\/place\/[^/]+$/);
    expect(new Set(all).size).toBe(all.length);
  });

  it("lists only bare metro and state documents in their shards", () => {
    for (const path of paths(metroSitemap())) expect(path).toMatch(/^\/metro\/[^/]+$/);
    for (const path of paths(stateSitemap())) expect(path).toMatch(/^\/state\/[^/]+$/);
  });

  it("never lists a brief or compare URL in any shard", async () => {
    const all = [...(await allPlacePaths()), ...paths(metroSitemap()), ...paths(stateSitemap())];
    expect(all.some((path) => path.includes("/brief"))).toBe(false);
    expect(all.some((path) => path.startsWith("/compare"))).toBe(false);
  });

  it("robots.txt enumerates exactly the generated place shards", async () => {
    const shards = await generateSitemaps();
    const listed = (robots().sitemap as string[]).map((url) => new URL(url).pathname);
    expect(listed).toContain("/sitemap.xml");
    expect(listed).toContain("/metro/sitemap.xml");
    expect(listed).toContain("/state/sitemap.xml");
    expect(listed.filter((path) => path.startsWith("/place/sitemap/"))).toEqual(
      shards.map((shard) => `/place/sitemap/${shard.id}.xml`),
    );
  });

  it("robots.txt keeps compare and api disallowed", () => {
    const rules = robots().rules as Array<{ disallow?: string | string[] }>;
    const disallowed = rules.flatMap((rule) =>
      Array.isArray(rule.disallow) ? rule.disallow : rule.disallow ? [rule.disallow] : [],
    );
    expect(disallowed).toContain("/compare");
    expect(disallowed).toContain("/api/");
  });
});
