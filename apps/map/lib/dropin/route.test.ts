import { expect, it } from "vitest";
import { parseCellRequest } from "@/lib/world/cell/grid";
import { cellAddress, openedCell, withinLimits } from "./city";

/** Whether the route serves the cell that would be warmed for this point. */
const served = (lon: number, lat: number) =>
  !("error" in parseCellRequest(new URL(cellAddress(openedCell([lon, lat])), "https://x.test").searchParams));

it("offers a place exactly where the route serves its cell: every row, at the 180 degree line and away from it", () => {
  const wrong: Array<[number, number]> = [];
  let refused = 0;
  for (let cy = Math.ceil(-80 / 0.009); cy < Math.floor(80 / 0.009); cy++) {
    const lat = (cy + 0.5) * 0.009;
    const step = Math.round((0.009 / Math.cos((lat * Math.PI) / 180)) * 1e4) / 1e4;
    const last = Math.floor(180 / step);
    for (const cx of [-last - 1, -last, -last + 1, -last + 2, -1, 0, last - 3, last - 2, last - 1, last]) {
      // The first and last cells reach over the line; the point has to be on this side of it.
      const lon = Math.max(-179.99999, Math.min(179.99999, (cx + 0.5) * step));
      const ok = served(lon, lat);
      if (!ok) refused++;
      if (ok !== withinLimits([lon, lat])) wrong.push([lon, lat]);
    }
  }
  expect(wrong).toEqual([]);
  expect(refused).toBeGreaterThan(17_000);
});
