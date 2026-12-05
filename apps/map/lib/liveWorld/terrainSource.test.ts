import { writeArrayBuffer } from "geotiff";
import { describe, expect, it, vi } from "vitest";
import type { SceneWindow } from "./scene";
import { decodeTerrainGrid, parseGeoidCorner, readTerrainBody, TERRAIN_LIMITS } from "./terrainSource";

const window: SceneWindow = {
  bbox: [-85.77, 38.28, -85.75, 38.30], origin: { lon: -85.76, lat: 38.29 }, radiusM: 1000,
};

function fixture(values: number[], overrides: Parameters<typeof writeArrayBuffer>[1] = {}): ArrayBuffer {
  return writeArrayBuffer(Float32Array.from(values), {
    width: 3, height: 3, GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4326, GTRasterTypeGeoKey: 1,
    ModelTiepoint: [0, 0, 0, -85.775, 38.305, 0], ModelPixelScale: [0.01, 0.01, 0],
    GDAL_NODATA: "-9999", ...overrides,
  });
}

describe("bounded USGS Float32 GeoTIFF", () => {
  it("reads real georeference sample centers and north-first metres, preserving zero, negatives and NoData", async () => {
    const raster = await decodeTerrainGrid(fixture([5, 8, 3, 0, -9, -9999, 6, 7, 2]), window);
    expect(raster).toMatchObject({ width: 3, height: 3, elevationsM: [5, 8, 3, 0, -9, null, 6, 7, 2] });
    raster.bbox.forEach((value, i) => expect(value).toBeCloseTo(window.bbox[i], 10));
  });

  it("uses a point georeference without applying the area shift", async () => {
    const raster = await decodeTerrainGrid(fixture(Array(9).fill(1), {
      GTRasterTypeGeoKey: 2, ModelTiepoint: [0, 0, 0, -85.77, 38.3, 0],
    }), window);
    raster.bbox.forEach((value, i) => expect(value).toBeCloseTo(window.bbox[i], 10));
  });

  it("rejects all-NoData, invalid floating point samples and unrelated geographic windows", async () => {
    await expect(decodeTerrainGrid(fixture(Array(9).fill(-9999)), window)).rejects.toThrow(/did not return bare-earth/);
    await expect(decodeTerrainGrid(fixture([1, 2, 3, 4, 5, Infinity, 7, 8, 9]), window)).rejects.toThrow(/usable WGS84/);
    await expect(decodeTerrainGrid(fixture(Array(9).fill(1), {
      ModelTiepoint: [0, 0, 0, -84, 38.305, 0],
    }), window)).rejects.toThrow(/usable WGS84/);
  });

  it("rejects oversized dimensions, unsupported sample format, overlarge blocks and compressed raster data", async () => {
    await expect(decodeTerrainGrid(fixture(Array(390).fill(1), { width: 130 }), window)).rejects.toThrow(/usable WGS84/);
    await expect(decodeTerrainGrid(fixture(Array(9).fill(1), { SampleFormat: [1] }), window)).rejects.toThrow(/usable WGS84/);
    await expect(decodeTerrainGrid(fixture(Array(9).fill(1), { StripByteCounts: [1_000_000] }), window)).rejects.toThrow(/usable WGS84/);
    await expect(decodeTerrainGrid(fixture(Array(9).fill(1), { Compression: 8 }), window)).rejects.toThrow(/usable WGS84/);
  });

  it("rejects truncated TIFFs and directory offsets or sizes before parsing the raster", async () => {
    const bytes = fixture(Array(9).fill(1));
    const malformed = bytes.slice(0);
    const view = new DataView(malformed);
    const directory = view.getUint32(4);
    view.setUint32(directory + 6, 0xffffffff);
    await expect(decodeTerrainGrid(malformed, window)).rejects.toThrow(/usable WGS84/);
    await expect(decodeTerrainGrid(bytes.slice(0, -1), window)).rejects.toThrow(/usable WGS84/);
    await expect(decodeTerrainGrid(new ArrayBuffer(TERRAIN_LIMITS.tiffBytes + 1), window)).rejects.toThrow(/usable WGS84/);
  });
});

describe("bounded publisher body", () => {
  it.each([TERRAIN_LIMITS.tiffBytes, TERRAIN_LIMITS.geoidBytes])("rejects over %d bytes with and without a length header", async (limit) => {
    const signal = new AbortController().signal;
    await expect(readTerrainBody(new Response(new Uint8Array(limit + 1)), limit, signal)).rejects.toThrow(/size limit/);
    const cancel = vi.fn();
    const stream = new ReadableStream({ cancel });
    const headers = { "content-length": String(limit + 1) };
    await expect(readTerrainBody(new Response(stream, { headers }), limit, signal)).rejects.toThrow(/size limit/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels a stalled body when the shared publisher deadline expires", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({ cancel });
    const deadline = new AbortController();
    const read = readTerrainBody(new Response(stream), TERRAIN_LIMITS.geoidBytes, deadline.signal);
    deadline.abort(new Error("fixture deadline"));
    await expect(read).rejects.toThrow(/fixture deadline/);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("NOAA corner response", () => {
  const lon = -85.7645, lat = 38.28055;
  const observed = { lon, lat, geoidModel: "GEOID18", units: "m", geoidHeight: -33.377, error: 0.034 };
  it("accepts the NOAA model 14 height and reported error in metres", () => {
    expect(parseGeoidCorner(observed, lon, lat)).toEqual({ offsetM: -33.377, errorM: 0.034 });
  });

  it.each([
    { lon: 274.2355 }, { lat: 38.29 }, { units: "ft" }, { geoidModel: "GEOID12B" },
    { geoidHeight: "-33.377" }, { geoidHeight: Infinity }, { error: null }, { error: -1 },
  ])("refuses mismatched or malformed corner response %j", (change) => {
    expect(() => parseGeoidCorner({ ...observed, ...change }, lon, lat)).toThrow(/usable GEOID18/);
  });
});
