import { describe, expect, it } from "vitest";
import type { Provenance } from "@/lib/provenance/types";
import { EDGE_HEADER, freshForS, keepAtEdge } from "./edge";

const NOW = Date.parse("2026-12-05T15:20:00Z");
const read = (agoS: number) => ({ retrievedAt: new Date(NOW - agoS * 1000).toISOString() }) as Provenance;

describe("what the edge may repeat", () => {
  it("counts from the oldest reading and never past the time", () => {
    expect(freshForS([read(0)], 900_000, NOW)).toBe(900);
    expect(freshForS([read(10), read(300)], 900_000, NOW)).toBe(600);
    expect(freshForS([read(10), read(901)], 900_000, NOW)).toBe(0);
  });
  it("gives nothing without a reading time it can trust", () => {
    expect(freshForS([], 900_000, NOW)).toBe(0);
    expect(freshForS([{ retrievedAt: "soon" } as Provenance], 900_000, NOW)).toBe(0);
    expect(freshForS([read(-60)], 900_000, NOW)).toBe(0);
  });
  it("leaves an incomplete or old answer without the mark", () => {
    expect(keepAtEdge(new Response(), true, 60).headers.get(EDGE_HEADER)).toBe("max-age=60");
    expect(keepAtEdge(new Response(), false, 60).headers.has(EDGE_HEADER)).toBe(false);
    expect(keepAtEdge(new Response(), true, 0).headers.has(EDGE_HEADER)).toBe(false);
  });
});
