# Drop in, version 2: one city page for the whole world (frozen contract)

One version: the live engine and page stay; the good parts of draft #335 (commit 0fa2570) come into them. Additive to INTERFACES.md.
Real: street lines, footprints, courtyards, mapped heights, water, green areas, tree and signal positions, ground heights, sky, weather.
Invented, and said so on the page: facades, unmapped heights, widths, kerbs, tree shapes and sizes, single trees inside mapped woods, signal timing, cars, people.
Never emit names, shops, offices, amenities, addresses, owners, wikidata. Only sources the site already has (OSM, AWS terrain tiles, USGS 3DEP, NAIP).

## Route `GET /api/world/cell?cx=<int>&cy=<int>[&part=ground]`
Cell grid exactly as INTERFACES.md ("Cells"). Nothing else is accepted (400). 400 as well when |row centre latitude| > 80 or the window touches the 180 degree line.
Window = cell bounds plus 0.0006 deg latitude and 0.0006/cos(lat) longitude on each side.
Errors: `{error, retryAfterS?}` with status 429/502/503/504, `retry-after`, `cache-control: no-store`. A failure is never an empty city.
Good reply: `public, max-age=3600, s-maxage=604800, stale-while-revalidate=2592000`; doubtful reply: s-maxage 3600 or less.

### default part: `{data: <scene>, provenance, generatedAt}`
```jsonc
{ "schema": "arxiviq.scene/3", "cell": {"cx":0,"cy":0}, "bbox": [w,s,e,n] /*window*/, "fetchedAt": 0 /*ms*/,
  "source": { "name","publisher","url","license","observedAt": "2026-12-23T18:51:21Z" },
  "roads": [ /* as scene/2: id "osm:way:N", nodeIds, coordinates [lon,lat], highway, oneway, bridge, tunnel, level, widthM, widthSource */ ],
  "footways": [ /* optional, and not sent yet: streets for people on foot. id, nodeIds, coordinates, bridge, tunnel, level, widthM as in roads; highway "pedestrian"|"footway"|"path"|"steps" */ ],
  "buildings": [ /* as scene/2; id "osm:way:N" or "osm:relation:N" ("osm:relation:N:k" for its k-th outline, k>=1); rings[0] outer, others courtyards; heightM, heightSource;
                    fromM, parts, partsCover: optional, sent only where the map has them, see below */ ],
  "areas": [ { "id", "kind": "water"|"grass"|"wood"|"sand"|"paved", "rings": [[[lon,lat],...]] } ],
  "lines": [ { "id", "kind": "river"|"stream"|"canal", "coordinates": [[lon,lat],...], "widthM": 12|null } ],
  "trees": [ [lon, lat, heightM|null, crownM|null, leaf /*0 unknown,1 broad,2 needle,3 palm*/] ],
  "signals": [ [lon, lat, osmNodeId] ],
  "lamps": [ [lon, lat] ],
  "complete": true, "notes": [] }
```
`footways` may be missing, `null` or empty. An entry that cannot be read, or has more than 2,000 points (more than any way in OpenStreetMap), is left out and the rest is used. `footways` never repeats a street of `roads`, and leaves out what belongs to one (`footway=sidewalk`, `crossing`), areas, and ways that are indoors or closed to the public. A node shared with a street has the same id and the same place in both.
`fromM` is the lower edge of a building that does not begin at the ground, such as a bridge between two houses, in metres above the ground there; one that is not below `heightM` is taken as 0.
`parts` of a building (`building:part` in OpenStreetMap) may be missing, `null` or empty: `[{ "rings": [...], "heightM": 330, "fromM": 20 }]`. `rings` as for a building; `heightM` is the upper edge and `fromM` the lower one, both in metres above the ground at the building, not above each other. Without `fromM` a part stands on the ground; without `heightM` it is as high as the building, which only a part that stands on the ground may be. `partsCover: true` says that the parts are all of the building: its outline is then not drawn. Otherwise outline and parts are both drawn. A part that cannot be read, crosses itself, is smaller than 0.05 m2, has no 0.1 m between its edges, is 1,000 m high or more, or reaches more than 20 m beyond the box round the outline is left out and the rest is used; if none is left, the outline is drawn. Inside a part a value of the wrong type costs only that part. In the building itself it makes the whole reply unreadable, as with the building's other fields: a `parts` that is no list, a `fromM` that is no number, a `partsCover` that is neither true nor false. A part belongs to the cell of its building.
What the route sends: a part goes to the smallest outline round a point of it that is at least half its size and that it leaves by no more than 20 m; without one it is a building of its own, with its own number and `fromM`. `partsCover` is set when at least 95 % of a lattice of points on the outline lie under parts. Heights: `height` or `building:levels` x 3 m plus the roof (then `heightSource: "levels"` stands in the part, which the engine does not read); lower edges: `min_height` or `building:min_level` x 3 m. A lower edge without a height is left out.
Roofs: `roof:shape` pyramidal, cone, dome and onion come as parts too, a stack of up to 24 of them, a metre thick or, above 24 m, more, each the outline drawn smaller about its middle and never narrower than 0.8 m. Only for an outline without courtyards that fills 90 % of its hull. `height` includes the roof, so the walls end at `height` less `roof:height` (or `roof:levels` x 3 m). Where that is not mapped, a dome or onion is as high as half its width and the others stay flat. So do gabled, hipped, round (a barrel) and all other shapes. At most 800 steps in a cell, the highest roofs first. The page draws no window in the last 1.05 m below the top of a wall over 9 m high, which keeps these steps blank; thicker ones may show some. Every step more than 9 m up also has the engine's low wall round its roof, so a spire ends 0.6 m higher than mapped.
Coordinates at most 7 decimals. Areas and lines are cut to the window. **Area rings follow the even-odd rule** and may have edges that coincide along the window's border (from cutting); readers must cope.
The sea is an area `water` made from coastline ways (land on the left), closed along the window; if that cannot be done without guessing, leave it out and say so in `notes`.
`lines` leaves out waterways in tunnels or culverts and river centre lines lying inside a water area. Never cut buildings or roads. If the reply would pass 3.5 MB: drop building parts (the outlines stay), then lamps, then trees, then grass/wood/sand/paved, in that order, set `complete:false` and add a note. Streets, buildings and water are never dropped silently.

### `part=ground`: `{data: arxiviq.terrain/1, ...}` for any place on Earth
status "ready"|"partial"|"unavailable", `verticalDatum: "mixed, near mean sea level"`, `grid {width,height,bbox (sample centres, w,s,e,n),elevationsM (northernmost row first)}`. 117 x 117 samples: 101 across the cell (both edges included) and 8 more of the same step on each side,
so neighbours in a row share edge samples exactly. From AWS terrain tiles z14, mended, false hills over dense building taken out (opening, then smoothing) while real hills stay.

## Engine (since ABI 2)
scene/1 and /2 still parse (no new layers). New exports:
- `props() -> ptr` (u32: ptr, count) of the last cell made, valid like `mesh()`. 32 bytes each: `pos f32x3, heading f32, high f32, kind f32, paint u32 rgba8, wide f32`. Model scaled by `wide` in x,y and `high` in z.
  Kinds: 30 broad tree, 31 needle tree, 32 palm (unit models: height 1, crown radius 1), 40 signal (model in metres, high=wide=1), 41 street lamp (same). `model(kind)` serves them in the ModelVertex layout; alpha codes added: 30 leaves, 20 bark, 80 signal red, 81 amber, 82 green, 90/100 unchanged.
- `cover() -> ptr` (u32: ptr, side) of the last cell made: side*side RGBA8 (side 256), row 0 at the NORTH edge, over the cell box; coverage 0..255: R grass, G wood, B sand, A paved. All zero when nothing is mapped.
Signal: `paint` = r: group 0 or 1, g: cycle offset in half seconds, b,a: 0. Phase t = (frame uniform 19 `time s` + offset/2) mod 50; group 0 green 0..20, amber 20..23, red otherwise; group 1 green 25..45, amber 45..48, red otherwise. Cars obey the same clock.
Water: vertex kind 6 in the cell mesh: uv = local x,y; data = [distance to shore in dm capped 65535, 0,0,0]; the ground is cut away or sunk beneath it. Neighbouring cells meet without a step. Bridges stand over it. Walkers and cars cannot enter it (`push_out` treats shores as low walls, `ray` does not); landing, parked cars, people, trees and lamps avoid it.
`status()` JSON gains `"trees":n,"signals":n,"water":bool`.

## Page
`net.cell({cx,cy,lat,lon,radius,...})`: streets from the new route; when it fails for another reason than 400/429/503, once from the old scene route, marked `about.plain`, not kept. 429/503 are waited for as asked. Two cells may be asked at once.
Ground: ONE source per visit, fixed by the first cell: USGS (in the lower 48 states also the site's terrain route) when the drop point is in one of USGS_BOXES and USGS has heights there and answers; `part=ground` for every cell otherwise. Never both in one visit.
Kept cells: new CACHE_FORM, so no old copies come back. NAIP only inside its area. "What is real" names the ground source actually used and says trees' shapes and signal timing are invented.

## Globe
Offered anywhere on Earth with |lat| <= 80; the lower-48 polygon goes. Search result entry "Drop in at <place>", a copyable link to the street, and the thirteen starting places come from #335's ideas. One page: /drop/index.html. Warm address = `/api/world/cell?cx=&cy=`.
