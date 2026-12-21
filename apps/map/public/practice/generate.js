// Explicit practice requests only. Keep private runs, files and camera state off the wire.
const WorldRequest = (() => {
  "use strict";

  const within = (v, lo, hi) => Number.isFinite(v) && lo <= v && v <= hi;
  const list = (v, lo, hi) => Array.isArray(v) && within(v.length, lo, hi);
  function decimal(v) {
    if (typeof v === "number") return v;
    if (typeof v !== "string" || v.length > 32) return NaN;
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim()) ? Number(v) : NaN;
  }
  function instant(v) {
    if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v)) return false;
    return Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === (v.includes(".") ? v : v.replace("Z", ".000Z"));
  }
  const timestamp = v => Number.isSafeInteger(v) && within(v, 1, 8.64e15);
  class RequestError extends Error {}
  function check(ok, message = "The map response could not be verified. Try another area.") {
    if (!ok) throw new RequestError(message);
  }

  // Match parseSceneWindow in lib/liveWorld/scene.ts, including outward OSM rounding.
  function bounds({lat, lon, radius}) {
    const dy = radius / 110500, edge = Math.abs(lat) + dy;
    check(edge <= 85, "Keep the full area within 85° of the equator.");
    const dx = dy / Math.cos(edge * (Math.PI / 180));
    const down = n => Math.floor(n * 1e7) / 1e7, up = n => Math.ceil(n * 1e7) / 1e7;
    const box = [down(lon - dx), down(lat - dy), up(lon + dx), up(lat + dy)];
    check(box[0] > -180 && box[2] < 180, "Move the area away from the 180° meridian.");
    return box;
  }

  function validate(input) {
    const lat = decimal(input?.lat), lon = decimal(input?.lon), radius = decimal(input?.radius);
    check(within(lat, -90, 90) && within(lon, -180, 180), "Enter a valid latitude and longitude in decimal degrees.");
    check(within(radius, 250, 1500), "Choose a radius between 250 and 1,500 metres.");
    const area = {lat, lon, radius};
    bounds(area);
    return area;
  }

  function match(envelope, area, schema) {
    const data = envelope?.data;
    check(data?.schema === schema && data.origin?.lat === area.lat && data.origin.lon === area.lon &&
      data.radiusM === area.radius && instant(envelope.generatedAt) && list(envelope.provenance, 1, 8));
    check([data.source?.name, data.source?.publisher, data.source?.license, data.source?.url]
      .every(v => typeof v === "string" && v.length > 0 && v.length <= 1024));
    check(list(data.notes, 0, 32) && data.notes.every(s => typeof s === "string" && s.length <= 1024));
    return data;
  }

  // Keep independent publisher clocks. Never promote estimate inputs to published samples.
  function receipt(envelope, id, seriesId, fetchedAt) {
    const rows = envelope.provenance.filter(p => p?.kind === "published" && p.seriesId === seriesId);
    const row = rows[0], publisher = row?.source?.publisher, releasedAt = row?.releasedAt ?? null;
    check(rows.length === 1 && row.source?.id === id && typeof publisher === "string" && publisher.length > 0 &&
      publisher.length <= 128 && instant(row.retrievedAt) && (releasedAt === null || instant(releasedAt)));
    if (seriesId !== "buildings") check(timestamp(fetchedAt) && fetchedAt === Date.parse(row.retrievedAt));
    return {seriesId: seriesId ?? "terrain", publisher, retrievedAt: row.retrievedAt, releasedAt};
  }

  function readScene(envelope, area) {
    const scene = match(envelope, area, "arxiviq.scene/2");
    const expected = bounds(area);
    check(list(scene.bbox, 4, 4) && scene.bbox.every((v, i) => v === expected[i]) && !("terrain" in scene));
    check(list(scene.roads, 0, 800) && list(scene.buildings, 0, 1200) && typeof scene.complete === "boolean");
    // Apply the live service's tighter input limits before AtlasGraph checks connectivity and local projection.
    let budget = 24000;
    const ids = new Set();
    function way(item, points, min) {
      check(typeof item.id === "string" && /^osm:way:[1-9]\d{0,15}$/.test(item.id) && !ids.has(item.id));
      ids.add(item.id);
      check(list(points, min, 512) && (budget -= points.length) >= 0 &&
        points.every(p => list(p, 2, 2) && within(p[0], -180, 180) && within(p[1], -90, 90)));
    }
    for (const road of scene.roads) {
      way(road, road.coordinates, 2);
      check(list(road.nodeIds, road.coordinates.length, road.coordinates.length) &&
        road.nodeIds.every(n => Number.isSafeInteger(n) && n > 0) &&
        typeof road.highway === "string" && /^[a-z][a-z0-9_-]{0,47}$/.test(road.highway) &&
        (road.widthM == null || within(road.widthM, 0.01, 100)) &&
        ["both", "forward", "reverse"].includes(road.oneway) && typeof road.bridge === "boolean" &&
        (road.tunnel === undefined || typeof road.tunnel === "boolean") &&
        (road.level === null || (Number.isInteger(road.level) && within(road.level, -10, 10))));
    }
    check(scene.roads.some(r => !r.bridge && !r.tunnel && !r.level), "No surface roads here. Try a different centre or radius.");
    for (const building of scene.buildings) {
      check(list(building.rings, 1, 1));
      const ring = building.rings[0];
      way(building, ring, 4);
      check(ring[0].every((value, axis) => value === ring.at(-1)[axis]));
      check(building.heightSource === "unknown" ? building.heightM === null :
        ["levels", "published"].includes(building.heightSource) && within(building.heightM, 0, 1200));
    }
    const roads = receipt(envelope, "openstreetmap", "roads", scene.fetchedAt);
    check(roads.publisher === scene.source?.publisher && roads.releasedAt === scene.source.observedAt);
    const receipts = [roads], warnings = [];
    if (scene.buildings.length || envelope.provenance.some(p => p?.seriesId === "buildings")) {
      const buildings = receipt(envelope, "openstreetmap", "buildings");
      check(buildings.publisher === roads.publisher);
      receipts.push(buildings);
    } else warnings.push("Building footprints are unavailable.");
    const has = text => scene.notes.some(note => note.includes(text));
    if (has("retained from an earlier retrieval")) warnings.push("Some geometry comes from an earlier retrieval.");
    if (has("North America backup map")) warnings.push("Some geometry comes from the North America backup map.");
    if (has("feature or vertex limit")) warnings.push("Some features were omitted to fit this area.");
    return {scene, receipts, warnings};
  }

  function readTerrain(envelope, area) {
    const terrain = match(envelope, area, "arxiviq.terrain/1");
    const {grid, geoid, status, checkedAt} = terrain;
    check(["ready", "partial", "stale"].includes(status) && terrain.verticalDatum === "NAVD88" &&
      timestamp(checkedAt) && terrain.fetchedAt <= checkedAt && geoid?.fetchedAt <= checkedAt);
    check(terrain.source.observedAt === null && geoid.model === "GEOID18" &&
      geoid.sourceUrl === "https://geodesy.noaa.gov/api/geoid/ght" && list(geoid.offsetsM, 4, 4) &&
      geoid.offsetsM.every(v => within(v, -150, 150)) && within(geoid.errorM, 0, 10));
    const {width, height, bbox, elevationsM} = grid;
    check([width, height].every(n => Number.isInteger(n) && within(n, 2, 129)) &&
      list(elevationsM, width * height, width * height) && elevationsM.every(v => v === null || within(v, -12000, 12000)));
    check(elevationsM.some(Number.isFinite) && (status === "stale" || (status === "partial") === elevationsM.includes(null)));
    check(list(bbox, 4, 4) && bbox.every(Number.isFinite));
    const [w, s, e, n] = bbox, [west, south, east, north] = bounds(area);
    check(w >= -125 && s >= 24 && e <= -66 && n <= 50 &&
      w <= west + 1e-7 && s <= south + 1e-7 && e >= east - 1e-7 && n >= north - 1e-7 &&
      e - w <= (east - west) * 1.1 && n - s <= (north - south) * 1.1);
    const elevation = receipt(envelope, "usgs-3dep", undefined, terrain.fetchedAt);
    check(elevation.publisher === terrain.source?.publisher);
    return {terrain, receipts: [elevation, receipt(envelope, "noaa-geoid18", "GEOID18", geoid.fetchedAt)]};
  }

  // Count decoded bytes too. Content-Length may be absent or describe a compressed response.
  async function readJSON(response, limit) {
    if (response.status === 429) throw new RequestError("Map service is busy. Wait a minute before trying again.");
    check(response.ok && !response.redirected, "Map service unavailable. Try again shortly.");
    check(/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type")) &&
      Number(response.headers.get("content-length")) <= limit);
    const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", {fatal:true});
    let size = 0, body = "";
    try {
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        size += value.byteLength;
        check(size <= limit);
        body += decoder.decode(value, {stream:true});
      }
      return JSON.parse(body + decoder.decode());
    } finally {
      reader.releaseLock();
    }
  }

  function create(fetcher = fetch) {
    let active = null, cache = null;
    function cancel() {
      active?.controller.abort();
      active = null;
    }

    function load(input, forced = false) {
      let area;
      try { area = validate(input); }
      catch (error) { return Promise.reject(error); }
      const key = new URLSearchParams(area).toString();
      if (active?.key === key) return active.promise;
      cancel();
      if (!forced && cache?.key === key && cache.expires > Date.now()) {
        return Promise.resolve(structuredClone(cache.result));
      }
      cache = null;
      const controller = new AbortController(), {signal} = controller;
      // A slow optional layer must not hold a good road network past its own deadline.
      async function request(part, limit, timeout, parse, deadline = new AbortController()) {
        const stop = AbortSignal.any([signal, deadline.signal]);
        const timer = setTimeout(() => deadline.abort(new RequestError("Map request timed out. Try again shortly.")), timeout);
        const cancelled = new Promise((_, reject) => {
          stop.addEventListener("abort", () => reject(stop.reason), {once:true});
        });
        async function read() {
          const response = await fetcher("/api/world/" + part + "?" + key, {
            signal:stop, mode:"same-origin", redirect:"error", credentials:"omit", cache:"no-store", referrerPolicy:"no-referrer",
          });
          stop.throwIfAborted();
          const envelope = await readJSON(response, limit);
          stop.throwIfAborted();
          return parse(envelope, area);
        }
        try {
          return await Promise.race([read(), cancelled]);
        } finally {
          clearTimeout(timer);
          deadline.abort();
        }
      }
      const terrainDeadline = new AbortController();
      const roads = request("scene", 4 * 1024 * 1024, 55000, readScene);
      const terrain = request("terrain", 512 * 1024, 35000, readTerrain, terrainDeadline).catch(() => null);
      const promise = roads.then(async result => {
        signal.throwIfAborted();
        // Allow 1.5 s after validated roads arrive, without extending the 35 s
        // deadline. Aborting the same request also stops a pending body read.
        const grace = terrainDeadline.signal.aborted ? null : setTimeout(() => terrainDeadline.abort(), 1500);
        let layer;
        try { layer = await terrain; }
        finally { clearTimeout(grace); }
        signal.throwIfAborted();
        if (layer) {
          result.scene = {...result.scene, terrain:layer.terrain};
          result.receipts.push(...layer.receipts);
          if (layer.terrain.status === "stale") result.warnings.push("Terrain uses an earlier elevation grid.");
          if (layer.terrain.grid.elevationsM.includes(null)) result.warnings.push("Some terrain samples are missing.");
        } else result.warnings.push("Terrain unavailable. Elevation is unknown.");
        cache = {key, expires: Date.now() + 60000, result: structuredClone(result)};
        return result;
      }).catch(error => {
        if (signal.aborted) throw signal.reason;
        controller.abort();
        if (error instanceof RequestError) throw error;
        throw new RequestError("Could not load this map. Check your connection and try again.");
      }).finally(() => {
        if (active?.controller === controller) active = null;
      });
      active = {key, controller, promise};
      return promise;
    }
    return {load, cancel};
  }
  return {create, validate};
})();

if (typeof module !== "undefined" && module.exports) module.exports = WorldRequest;
