import { describe, expect, it } from "vitest";
import type { Point } from "geojson";
import { destination } from "@/lib/globe/geo";
import type { LayerFeature, LayerId } from "@/lib/layers/types";
import type { LayerStatus } from "@/lib/store/globe";
import { buildFieldTrip } from "./plan";

const origin = { lon: 0, lat: 0 };

function point(id: string, coordinates: number[], layer: LayerId = "water"): LayerFeature<Point> {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates },
    properties: { id, layer, name: `Record ${id}`, source: "USGS" },
  };
}

describe("buildFieldTrip", () => {
  it("returns at most three nearest records with stable ties and one stop per layer and id", () => {
    const features = [
      point("near", [0.2, 0]),
      point("b", [0.03, 0]),
      point("near", [0.01, 0]),
      point("a", [-0.03, 0]),
      point("farther", [0.2, 0], "airports"),
    ];

    for (const input of [features, [...features].reverse()]) {
      const stops = buildFieldTrip(input, origin, {});
      expect(stops.map(({ key, lon }) => [key, lon])).toEqual([
        ["water:near", 0.01], ["water:a", -0.03], ["water:b", 0.03],
      ]);
    }
    const distinctLayers = [point("shared", [0, 0]), point("shared", [0, 0], "earthquakes")];
    expect(buildFieldTrip(distinctLayers, origin, {}).map((stop) => stop.key)).toEqual(["earthquakes:shared", "water:shared"]);
  });

  it("uses a 50 km great-circle radius and crosses the antimeridian", () => {
    const origin = { lon: 179.9, lat: 0 };
    const features = [
      point("outside", destination(origin.lat, origin.lon, 90, 50_010)),
      point("inside", destination(origin.lat, origin.lon, 90, 49_990)),
      point("across", [-179.9, 0]),
      point("same-side", [179.6, 0]),
    ];
    const stops = buildFieldTrip(features, origin, {});
    expect(stops.map((stop) => stop.id)).toEqual(["across", "same-side", "inside"]);
    expect(stops[0].lon).toBe(-179.9);
  });

  it("uses a supplied anchor for an area and never derives an anchor from its boundary", () => {
    const area: LayerFeature = {
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [[[0, 0], [0.02, 0], [0.02, 0.01], [0, 0]]] },
      properties: { layer: "heritage", id: "region", name: "Region", source: "NPS" },
    };
    expect(buildFieldTrip([area], origin, {})).toEqual([]);
    area.properties.anchor = [0.011, 0.003];
    const [stop] = buildFieldTrip([area], origin, {});
    expect(stop).toMatchObject({ lon: 0.011, lat: 0.003, feature: area });
    area.properties.anchor = [181, 0];
    expect(buildFieldTrip([area], origin, {})).toEqual([]);
  });

  it("captures original publisher and valid dates with an independent record snapshot", () => {
    const observedAt = Date.UTC(2026, 11, 2);
    const fetchedAt = Date.UTC(2026, 11, 3);
    const gauge = point("site", [0.03, 0, 15]);
    gauge.properties.observedAt = observedAt;
    gauge.properties.details = { "USGS record": "https://waterdata.usgs.gov/" };
    gauge.properties.extra = { readings: [{ stage: 5 }] };
    const status: LayerStatus = { count: 1, source: "USGS + NOAA NWPS", fetchedAt, loading: false };

    const [stop] = buildFieldTrip([gauge], origin, { water: status });
    expect(stop).toMatchObject({ source: "USGS", observedAt, fetchedAt, feature: gauge });
    gauge.geometry.coordinates[0] = 3;
    gauge.properties.details["USGS record"] = "changed";
    (gauge.properties.extra as { readings: { stage: number }[] }).readings[0].stage = 6;
    status.fetchedAt++;
    expect(stop.feature.geometry).toEqual({ type: "Point", coordinates: [0.03, 0, 15] });
    expect(stop.feature.properties.details?.["USGS record"]).toBe("https://waterdata.usgs.gov/");
    expect(stop.feature.properties.extra).toEqual({ readings: [{ stage: 5 }] });
    expect(stop.fetchedAt).toBe(fetchedAt);
  });

  it("leaves unknown dates empty and ignores the map status's default fetch time", () => {
    const gauge = point("site", [0.03, 0]);
    expect(buildFieldTrip([gauge], origin, {})[0]).toMatchObject({ observedAt: null, fetchedAt: null });
    gauge.properties.observedAt = Infinity;
    const status: LayerStatus = { count: 0, source: "", fetchedAt: 0, loading: true };
    expect(buildFieldTrip([gauge], origin, { water: status })[0]).toMatchObject({ observedAt: null, fetchedAt: null });
  });

  it("rejects simulated and label-only records, coverage outlines, and unsupported layers", () => {
    const simulated = point("simulated", [0, 0]);
    simulated.properties.simulated = true;
    const label = point("label", [0, 0]);
    label.properties.nameNotSearchable = true;
    const loadedBox = point("box", [0, 0]);
    loadedBox.properties.kind = "loaded-box";
    const unsupported: LayerId[] = ["traffic", "aircraft", "parcels", "licences", "companies", "wikipedia"];
    expect(buildFieldTrip([
      simulated, label, loadedBox, ...unsupported.map((layer) => point(layer, [0, 0], layer)),
    ], origin, {})).toEqual([]);
    const infrastructure: LayerId[] = ["airports", "dams", "plants"];
    expect(buildFieldTrip(infrastructure.map((layer) => point(layer, [0, 0], layer)), origin, {}).map((stop) => stop.layer))
      .toEqual(infrastructure);
  });

  it("handles an empty load and rejects incomplete identities, invalid coordinates and invalid origins", () => {
    const nameless = point("nameless", [0, 0]);
    nameless.properties.name = "  ";
    const sourceless = point("sourceless", [0, 0]);
    sourceless.properties.source = "";
    const features = [
      nameless, sourceless, point("", [0, 0]), point("out-of-range", [0, -91]),
      point("nonfinite", [NaN, 0]), point("missing-lat", [0]),
    ];
    expect(buildFieldTrip([], origin, {})).toEqual([]);
    expect(buildFieldTrip(features, origin, {})).toEqual([]);
    expect(buildFieldTrip([point("valid", [0, 0])], { lon: 181, lat: 0 }, {})).toEqual([]);
  });
});
