import { beforeEach, describe, expect, it } from "vitest";
import { buildFieldTrip } from "./plan";
import { useFieldTrip } from "./store";

const origin = { lon: -93, lat: 45 };
const stops = buildFieldTrip([0, 0.1, 0.2].map((offset, index) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [origin.lon, origin.lat + offset] },
  properties: { id: `site:${index}`, layer: "water", name: `Station ${index}`, source: "USGS" },
})), origin, {});

describe("useFieldTrip", () => {
  beforeEach(() => useFieldTrip.setState(useFieldTrip.getInitialState(), true));

  it("opens an empty trip and advancing it leaves it unchanged", () => {
    const { start, advance } = useFieldTrip.getState();
    start(origin, []);
    const empty = useFieldTrip.getState();
    expect(empty).toMatchObject({ open: true, origin, stops: [], index: 0, visited: [] });
    advance();
    expect(useFieldTrip.getState()).toBe(empty);
  });

  it("marks each stop visited in order and holds the final index after completion", () => {
    const { start, advance } = useFieldTrip.getState();
    start(origin, stops);
    expect(useFieldTrip.getState()).toMatchObject({ open: true, origin, stops, index: 0, visited: [] });
    advance();
    expect(useFieldTrip.getState()).toMatchObject({ index: 1, visited: [stops[0].key] });
    advance();
    expect(useFieldTrip.getState()).toMatchObject({ index: 2, visited: stops.slice(0, 2).map((stop) => stop.key) });
    advance();
    const complete = useFieldTrip.getState();
    expect(complete).toMatchObject({ index: 2, visited: stops.map((stop) => stop.key) });
    advance();
    expect(useFieldTrip.getState()).toBe(complete);
  });

  it("closes a trip, keeps closed trips from advancing, and resets progress on restart", () => {
    const { start, close, advance } = useFieldTrip.getState();
    start(origin, [...stops]);
    advance();
    close();
    const closed = useFieldTrip.getState();
    expect(closed.open).toBe(false);
    advance();
    expect(useFieldTrip.getState()).toBe(closed);

    const nextOrigin = { lon: 10, lat: 10 };
    start(nextOrigin, []);
    expect(useFieldTrip.getState()).toMatchObject({ open: true, origin: nextOrigin, stops: [], index: 0, visited: [] });
  });
});
