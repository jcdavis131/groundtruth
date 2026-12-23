# `GET /api/world/block`: the city in 400 m squares

Drop in builds a city from these. One square is one URL, the same for every visitor, so the CDN keeps it and
the public map and height services are asked once for everyone. Answers 404 unless the build has `DROP_IN=1`
(`lib/dropin/setting.ts`). CORS is open, no key.

## Ask

| URL | Gives | Usual wait, first visitor |
|---|---|---|
| `/api/world/block?epsg=32614&bx=1552&by=8372` | map elements **and** the first ground | the map service: seconds |
| `...&stage=first` | the first ground alone, from the worldwide terrain tiles | well under a second |
| `...&stage=fine` | the fine ground alone, from USGS 3DEP where it covers | 1 to 25 s |
| `/api/world/block?near=NE&epsg=32614&bx=1552&by=8372&ahead=3` | which squares to ask for next, in order; no data | none, pure arithmetic |

- `epsg`: WGS84 UTM zone, 32601 to 32660 north, 32701 to 32760 south.
- `bx`, `by`: whole numbers. The square is `[bx*400, bx*400+400] x [by*400, by*400+400]` metres in that zone
  (southern zones keep the 10,000,000 m false northing). `bx = floor(easting / 400)`, `by = floor(northing / 400)`.
- Up to half a degree past the zone's edge is allowed, so that a walk may cross it in one frame. Latitude 80 S to 84 N.
- `near`: `N NE E SE S SW W NW` (grid directions) or `here`. `ahead`: 1 to 6 squares, default 2.
- Anything else in the query, a number written another way (`+5`, `05`, `5.0`) or a parameter twice is a 400.
  There is no way to ask by free coordinates.

A good order for an arrival: `stage=first` and the plain URL together, then `stage=fine`, then the list from `near`.

## The reply (schema `arxiviq.block/1`)

The site's usual envelope: `{ data, provenance[], generatedAt, caveats? }`.

```jsonc
{
  "data": {
    "schema": "arxiviq.block/1",
    "epsg": 32614, "bx": 1552, "by": 8372,
    "origin": [620800, 3348800],                 // south-west corner, metres in the zone
    "sizeM": 400,
    "bbox": [-97.74, 30.26, -97.73, 30.27],      // west, south, east, north in degrees, around the square
    "stage": "block",                            // "block" | "first" | "fine", as asked
    "status": "ready",                           // "ready" | "partial": something in `gaps` is missing
    "gaps": [                                    // empty when ready
      { "what": "map", "why": "limit", "note": "..." }    // what: map | ground; why: limit | source
    ],

    "osm": {                                     // stage "block" only, else null
      "osm3s": { "timestamp_osm_base": "2026-12-23T07:00:00Z" },
      "elements": [                              // Overpass `out geom` elements, so an Overpass reader takes `osm` as it is
        { "type": "node", "id": 1, "lat": 30.26, "lon": -97.74, "tags": { "natural": "tree" } },
        { "type": "way", "id": 2, "tags": { "building": "yes" }, "geometry": [{ "lat": 30.26, "lon": -97.74 }] },
        { "type": "relation", "id": 3, "tags": { "building": "yes", "type": "multipolygon" },
          "members": [{ "type": "way", "ref": 4, "role": "outer", "geometry": [{ "lat": 30.26, "lon": -97.74 }] }] }
      ]
    },

    "ground": {
      "status": "ready",                         // "ready" | "partial" (some null) | "none" (no survey covers it)
      "source": "aws-terrain-tiles",             // "aws-terrain-tiles" (first) | "usgs-3dep" (fine)
      "datum": "mixed, near mean sea level",     // "NAVD88" for the fine ground (local datum on the islands)
      "n": 81, "stepM": 5,                       // first: 81 x 81 every 5 m. fine: 201 x 201 every 2 m
      "baseM": 148.2,
      "cm": [0, 3, 7]                            // n*n whole centimetres above baseM, or null where unknown
    }
  },
  "provenance": [ /* one entry per source: source{id,name,publisher,url,license}, upstreamUrl, retrievedAt, releasedAt */ ],
  "generatedAt": "2026-12-23T08:10:00.000Z"
}
```

**Ground order**: `cm[j * n + i]` is the height at `x = origin[0] + i*stepM`, `y = origin[1] + j*stepM`. Row 0 is the
**south** edge, both edges are included, so neighbouring squares share their edge samples and meet without a seam.
Height in metres = `baseM + cm / 100`.

**Elements**: a square holds every element that touches it, whole, not cut. An element on the border is in both
squares under the same `type` and `id`: keep the first. `nodes`, `bounds` and tags the city does not use are left
out (addresses, owners, phone numbers, contacts, the names of homes). A square with nothing mapped has `elements: []`.
It is `ready` when its neighbours have something or two map services agree that nothing is there; on the word of one
service alone it is `partial` with a gap `map`/`source` and is not kept.

**`ground`** is `null` when the plain URL has the map but the terrain tiles failed (gap `ground`/`source`): ask `stage=first`
again. `stage=fine` outside the surveyed area answers at once with `status: "none"`, `cm: null`, `baseM: null`.
The first ground is computed here from the tiles, so its receipt is an `estimate` that names them.

**`near`**: `data = { schema: "arxiviq.block-list/1", epsg, bx, by, near, ahead, blocks: [{ bx, by, ring, url }] }`,
most urgent first, `ring` = squares away from the centre. The first entries fall in different 800 m groups on
purpose: the service reads the map in groups of 2 x 2 squares, so the rest of a group then answers at once.

## Failure and caching

| Status | Meaning | `cache-control` |
|---|---|---|
| 200 `ready`, or `partial` with every gap `why: "limit"` | will not get better by asking again | `public, max-age=3600, s-maxage=604800, stale-while-revalidate=2592000` |
| 200 `partial` with a gap `why: "source"` | a source did not answer; the rest is good | `no-store` |
| 400 | the query is not one of the forms above | none |
| 404 | the build has Drop in switched off | `no-store` |
| 429, 503 `{ error, retryAfterS }` + `Retry-After` | too many new squares, or a source is busy or resting | `no-store` |
| 502, 504 `{ error, retryAfterS }` | the sources failed or were too slow | `no-store` |

A visitor may cause 24 new readings at once and then one every 4 s (a group of the map or the fine ground is one, the
first ground a quarter). Squares already built cost nothing. `429` says when the next one is free.

A failing source is never an empty city: when no map service gives a usable answer the plain URL is an error, not `elements: []`.

## How it is made

| File | Does |
|---|---|
| `grid.ts` | UTM, the strict request, the `near` list. No server imports: a page may use `toUtm`, `utmZone`, `nearBlocks` |
| `osm.ts` | the question to the map services, a strict reading of the answer, the cut into squares |
| `ground.ts` | readers for the two height files, the smoothing, the cut into squares |
| `sources.ts` | who is asked, when, how often; racing, resting, giving up |
| `service.ts` | what is remembered, one visitor's share, the reply |

The map and both grounds are read in groups of 2 x 2 squares (800 m), so a new place costs a quarter of the questions.
In the area where the site already uses Dresel Systems' copy that service is asked first and VK Maps after 3 s of silence;
elsewhere VK Maps first, then overpass-api.de. Each has one question of ours at a time per server process. A square too
crowded for its group is asked alone.

## Measured, 23 December 2026

The handler called in one process against the real services, one question at a time with pauses, nothing remembered at
the start. Sizes are gzip. One run each, on a shared machine: these are samples, not promises.
The services themselves had met some of these questions less than an hour before, so they may have answered from
their own memory: certainly the fine ground of San Francisco and Miami, whose 1 s is not a cold time.

| City | First ground | Map, cold | Read through | Elements / buildings | Map reply | Fine ground, cold |
|---|---|---|---|---|---|---|
| Austin | 0.3 s | 6.4 s | Dresel Systems | 466 / 107 | 27 kB | 12.6 s, 41 kB |
| Manhattan | 0.5 s | 14.9 s | VK Maps | 442 / 157 | 33 kB | 14.9 s, 55 kB |
| San Francisco | 0.6 s | 7.8 s | Dresel Systems | 575 / 84 | 42 kB | 1.4 s, 39 kB |
| Miami | 0.3 s | 5.4 s | Dresel Systems | 386 / 123 | 27 kB | 1.0 s, 35 kB |
| Boulder | 0.2 s | 4.1 s | Dresel Systems | 666 / 117 | 37 kB | 12.0 s, 49 kB |
| Paris | 0.3 s | 13.8 s | VK Maps | 1347 / 242 | 122 kB | none |
| Tokyo | 0.4 s | 11.4 s | VK Maps | 635 / 191 | 51 kB | none |
| Sydney | 0.2 s | 25.9 s | VK Maps | 772 / 87 | 60 kB | none |
| Sao Paulo | 0.3 s | 11.1 s | VK Maps | 487 / 372 | 58 kB | none |
| Nantes | 0.6 s | 13.3 s | VK Maps | 1172 / 245 | 74 kB | none |

Asked again, or its neighbour in the same group: 0 to 12 ms. Over HTTP from a production build, five cities in the
United States: map cold 2.4 to 13.3 s, again 8 to 80 ms.

The public services fail often. Sao Paulo and Nantes got errors (502, 503, 504) on the first run, when VK Maps and
overpass-api.de failed together, and answered on a later one; the row shows the later one. 3DEP gave up on some groups
after 10 s and answered the same address on a later call. The page must expect an error, wait `retryAfterS` and ask again.
What the CDN keeps has not been measured: that needs a deployment.
