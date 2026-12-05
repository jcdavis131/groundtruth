import { describe, expect, it } from "vitest";
import type { LayerFeature, LayerId } from "@/lib/layers/types";
import { projectPoint, projectWorldObjects, publicSource, validWorldRegion, worldBox, worldQueryView } from "./project";

const region = { lon: 0, lat: 0, radiusM: 1000 };
const fetchTime = Date.UTC(2026, 11, 6);
const actor = { id: "aircraft", role: "actor", attribution: "adsb.lol" } as const;

function point(id: string, coordinates: number[], layer: LayerId = "aircraft"): LayerFeature {
  return {
    type: "Feature", geometry: { type: "Point", coordinates },
    properties: { id, layer, source: "adsb.lol", name: "sensitive title omitted" },
  };
}

describe("live world coordinates", () => {
  it("uses WGS84 local east, north and up with independent horizontal and height axes", () => {
    expect(projectPoint(region, 0, 0)).toEqual([0, 0, 0]);
    const east = projectPoint(region, 0.001, 0);
    const north = projectPoint(region, 0, 0.001);
    expect(east[0]).toBeCloseTo(111.3195, 3);
    expect(east[1]).toBe(0);
    expect(north[0]).toBe(0);
    expect(north[1]).toBeCloseTo(110.5743, 3);
    expect(projectPoint(region, 0, 0, 150)[2]).toBeCloseTo(150);
    expect(projectPoint({ lon: 179.999, lat: 0, radiusM: 1000 }, -179.999, 0)[0]).toBeCloseTo(222.639, 2);
  });

  it("uses a fixed near-place query and the same valid windows as the scene route", () => {
    expect(validWorldRegion(region)).toBe(true);
    expect(validWorldRegion({ ...region, lat: 84.5 })).toBe(true);
    expect(validWorldRegion({ ...region, lat: 85 })).toBe(false);
    expect(validWorldRegion({ ...region, lon: 179.997 })).toBe(false);
    expect(validWorldRegion({ ...region, radiusM: 50_000 })).toBe(false);
    expect(worldQueryView(region)).toEqual({ lon: 0, lat: 0, height: 1000, heading: 0, pitch: -90, bbox: worldBox(region) });
  });
});

describe("regional layer objects", () => {
  it("retains typed motion and separate dates, with opaque stable layer-qualified identifiers", () => {
    const p = point("owner-123-oak-st", [0.001, 0, 120]);
    p.properties = {
      ...p.properties, heading: 45, speed: 39, altitude: 120, observedAt: fetchTime - 5000,
      imageUrl: "https://tiles.example/private?token=credential", extra: { parcelOwner: "Private Owner" },
      details: { address: "123 Oak St", link: "https://tiles.example/private?token=credential" },
    };
    const [object] = projectWorldObjects(region, actor, [p], "adsb.lol", fetchTime).objects;
    expect(object).toMatchObject({
      id: expect.stringMatching(/^aircraft:[a-f0-9]{16}$/), source: "adsb.lol", observedAt: fetchTime - 5000, fetchedAt: fetchTime,
      speedMps: 39, headingDeg: 45, geometry: { kind: "point", point: { wgs84: [0.001, 0, 120] } },
    });
    expect(JSON.stringify(object)).not.toMatch(/Private Owner|123 Oak|owner-123|credential|imageUrl|details|extra/);
    p.geometry = { type: "Point", coordinates: [0.002, 0] };
    expect(projectWorldObjects(region, actor, [p], "adsb.lol", fetchTime + 30_000).objects[0].id).toBe(object.id);
    expect(publicSource("Ports & Water Authority")).toBe("Ports & Water Authority");
    expect(publicSource("https://publisher.invalid?token=private")).toBeNull();
  });

  it("rejects far points, nonfinite coordinates, simulated rows and label-only/private points", () => {
    const sim = point("sim", [0, 0]);
    sim.properties.simulated = true;
    const label = point("label", [0, 0]);
    label.properties.nameNotSearchable = true;
    const coverage = point("box", [0, 0]);
    coverage.properties.kind = "loaded-box";
    expect(projectWorldObjects(region, actor, [sim, label, coverage, point("far", [1, 0]), point("bad", [Infinity, 0])], "adsb.lol", fetchTime).objects)
      .toEqual([]);
    const parcel = { id: "parcels", role: "geometry", attribution: "County" } as const;
    expect(projectWorldObjects(region, parcel, [point("owner", [0, 0], "parcels")], "County", fetchTime).objects).toEqual([]);
  });

  it("clips linework and preserves containment without fabricating a polygon perimeter", () => {
    const shape = { id: "heritage", role: "geometry", attribution: "NPS" } as const;
    const crossing: LayerFeature = {
      ...point("line", [0, 0], "heritage"), geometry: { type: "LineString", coordinates: [[-1, 0], [1, 0]] },
    };
    const polygon: LayerFeature = {
      ...point("polygon", [0, 0], "heritage"),
      geometry: { type: "Polygon", coordinates: [[[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]]] },
    };
    const output = projectWorldObjects(region, shape, [crossing, polygon], "NPS", fetchTime).objects;
    expect(output.find((object) => object.geometry.kind === "boundary")?.geometry)
      .toEqual({ kind: "boundary", fragments: [], containsOrigin: true, truncated: false });
    const line = output.find((object) => object.geometry.kind === "line")?.geometry;
    if (!line || line.kind !== "line") throw new Error("Expected sampled linework");
    expect(line.fragments[0][0].wgs84[0]).toBeCloseTo(worldBox(region)[0]);
    expect(line.fragments[0][1].wgs84[0]).toBeCloseTo(worldBox(region)[2]);
    expect(line.fragments[0][1].wgs84[2]).toBeNull();
  });

  it("keeps an antimeridian-straddling boundary from covering the opposite side of the world", () => {
    const boundary: LayerFeature = {
      ...point("date-line", [0, 0], "heritage"),
      geometry: { type: "Polygon", coordinates: [[[179, -1], [-179, -1], [-179, 1], [179, 1], [179, -1]]] },
    };
    expect(projectWorldObjects(region, { id: "heritage", role: "geometry", attribution: "NPS" }, [boundary], "NPS", fetchTime).objects).toEqual([]);
  });

  it("bounds dense layers and keeps deterministic nearest records", () => {
    const dense = Array.from({ length: 180 }, (_, i) => point(`record-${i}`, [i * 0.00004, 0]));
    const result = projectWorldObjects(region, actor, dense, "adsb.lol", fetchTime);
    expect(result.objects).toHaveLength(64);
    expect(result.truncated).toBe(true);
    expect(result).toEqual(projectWorldObjects(region, actor, [...dense].reverse(), "adsb.lol", fetchTime));
  });
});
