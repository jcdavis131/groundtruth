# `GET /api/world/cell`: one square kilometre of anywhere

Drop in builds a city from these. One cell is one URL, the same for every visitor, so the CDN keeps it and the public
map services are asked once for everyone. CORS is open, no key.

| URL | Gives |
|---|---|
| `/api/world/cell?cx=-9399&cy=3363` | the scene (`arxiviq.scene/3`): streets, buildings, water, green, trees, signals, lamps |
| `...&part=ground` | the ground (`arxiviq.terrain/1`): 117 x 117 heights |

- Row `cy = floor(lat / 0.009)`, column `cx = floor(lon / step)`, `step = 0.009 / cos(latitude of the row's middle)`
  rounded to 4 decimals. The page counts the same way (`lib/dropin/city.ts`); a test holds the two together.
- The window is the cell and 0.0006 degrees of latitude, some 66 m, around it.
- Anything else in the query, a number written another way or a parameter twice is a 400. So is a row past 80 degrees and
  a window that touches the 180 degree line.

The fields are in `public/openapi.json`.

## The scene

`osm.ts` asks and reads, `scene.ts` converts, `rings.ts` does the geometry.

- Roads, heights and what counts as a sound outline follow `lib/liveWorld/sceneSource.ts`, by the same functions.
- Roads and buildings come whole. Areas and waterways are cut to the window. Area rings follow the even-odd rule.
- A building made of several ways is joined from them, with its courtyards.
- `building=roof` comes with `kind: "roof"`, so that the page's engine does not make a tall house of a canopy that says no
  height. The store kept its name for this: cells from before have no such field and are read as ever, only with those roofs
  as high as before. They are renewed when somebody asks for them after a week, who still gets the old reply.
- Parts of buildings (`building:part`) come with the smallest building that holds them, and stand in for its outline
  (`partsCover`) when they cover nine tenths of it, one of them begins where the building does, one is at least nine tenths
  as high as the building is mapped, and all of it lies in the window. Left out, with a note that says how many: parts in no
  mapped building, and parts that say no height between their lower and upper edge. A part that reaches 19 m beyond a
  building is not that one's. The page's engine draws neither (`CELL3.md` in `apps/drop`), and what it does not draw must
  not stand in for an outline.
- A bridge mapped as a building comes only with a lower edge (`min_height`, `building:min_level`): otherwise it would stand
  across its own street. A ruin comes only with a height: otherwise it would be a whole house with windows. Either comes
  without them when it has parts that say how high they are, as the Rialto Bridge and Trajan's Column do, and then only as
  those parts, as far as they lie in the window. Of 1,087 left out in the recorded cell of the Roman Forum 703 are smaller than 5 m², but some of the others
  do stand, such as the Temple of Antoninus and Faustina, and are missing now. A note says how many are left out.
- The sea comes from coastline ways, land on their left, closed along the window. Where that would need a guess it is left
  out, `complete` is false and a note says so.
- Names, shops, offices, addresses, owners and uses are not read at all (`TAGS` in `osm.ts`).
- Above 3.5 MB lamps go first, then trees, parts of buildings (with the ruins and bridges that only they describe), grass,
  woods, sand and paved ground. Streets, other buildings and water never do: when they alone are too much the answer is a 502.

Known gaps: the map services find what has a point or an edge in the window, so a cell wholly inside a lake, a forest or
the open sea says nothing about it. An area of more than 2,000 ways is not fetched, and is counted in a note.

`overture.ts` makes the same elements out of rows of Overture Maps, which gives out OpenStreetMap as files mixed with data of
other makers; only the map's passes. Nothing calls it yet: `__tests__/overture.test.ts` first tries it on recorded rows, with
the page's own engine. A cell needs the street rows of `streetBox`, 350 m past its window, or a roundabout on a border breaks.

## The ground

`ground.ts`. AWS terrain tiles, zoom 14: broken heights mended, read with a cubic B-spline on a lattice counted from the
equator and Greenwich, so that neighbours in a row share their samples exactly. Rows of a different `step` do not share
sample places, only the land.

Heights from space show roofs. What is narrower than about 250 m and stands out is taken off, then the rest is smoothed; on
a hillside only what is narrower than some 90 m, so that hills stay. A tile that comes from a national bare-earth survey
is left as it is. North of about 60 degrees the fine tiles count from the ellipsoid, 66 m off at Reykjavik; there zoom 10
or 9 stands in, and a note says so.

## Keeping, waiting, failing

- Good: a week at the CDN, then a month of "serve it and refresh behind", but only until the next deploy: Vercel keeps
  copies at the edge for one deployment (its docs, read on 24 December 2026, not measured). An old copy of the map: an
  hour. An empty place that only one service vouches for, old or new: not kept. A failure: `no-store`, `retry-after`, and
  never an empty city; this process remembers it for as long as `retry-after` says, 8 s to 10 minutes, and does not ask
  again before.
- Good cells also lie in the store that all processes on the host share, and stay there through deploys: a week, then the
  old one is served while a new one is made. A deploy does not empty this store. So when what is kept changes, raise the
  number in the name of its store (`service.ts`: `world-cell-3` for scenes, `world-cell-1` for grounds), or old cells go on being served. When the store is full, Vercel drops what was
  asked for least lately. Each cell carries the tags `world-cell` and its own key, such as `scene/-9399/3363` or `ground/-9399/3363`, so that `revalidateTag` can
  throw it away. Nothing calls that yet, and it does not reach the copies at the edge and in running processes: those go
  with the next deploy.
- `sources.ts` asks one question at a time per service, 2 s apart, shares its gates with `/api/world/scene`, lets a service that
  failed rest, asks a second one after 3 s of silence and believes in an empty place only when two say so.
- Too much for one question: the cell is asked in quarters, two at a time. Quarters that came are kept in this process, so
  the next try asks only for the rest.

## Load

Per process, whatever comes in, this route asks at most 360 questions an hour each of Dresel Systems and VK Maps and 60 of
overpass-api.de, a sixth of that at once. `/api/world/scene` (the same first two) and `/api/roads` (the third) are not in this
count. overpass-api.de asks its users to stay under about 10,000 requests and 1 GB a day (its
[manual](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html), read for draft #335 on 23 December 2026). 60 an hour is
1,440 a day; at the 1 to 8 MB (unpacked) measured below a full day comes near 1 GB packed, so do not raise it. The parts of
buildings, asked for since the end of December 2026 and not in that table, make an answer 2 to 48 % larger, packed, on nine recorded
cells; Westminster came in 5.0 s from VK Maps, 3.7 MB unpacked and 0.67 MB packed. The other two numbers are our own choice. Several processes multiply all of them.

One visitor may cause 24 new cells at once and some 130 in the first hour, and holds at most 4 of the 16 waiting places; who has had little comes first. A new ground is a sum of 0.1 to 0.7 s, so grounds are worked out one after the other, at most 4
of one visitor and 16 in all; more are turned away. The globe asks for a cell ahead of a landing only below 5 km, 3 times a visit.

## Measured, 23 December 2026

One run each, on a shared machine: samples, not promises. Map service, bytes and time are for the question alone.

| Cell | Read through | Answer | Bytes | Scene | gzip | Roads / buildings |
|---|---|---|---|---|---|---|
| Manhattan | VK Maps | 12.9 s | 2.1 MB | 627 kB | 119 kB | 212 / 1264 |
| Shibuya | VK Maps | 9.4 s | 2.2 MB | 721 kB | 139 kB | 346 / 2137 |
| Paris | VK Maps | 9.8 s | 4.2 MB | 1264 kB | 275 kB | 211 / 2051 |
| Austin | VK Maps | 6.1 s | 1.4 MB | 437 kB | 90 kB | 253 / 626 |
| Battery Park | Dresel Systems | 16.0 s | 2.6 MB | 779 kB | 168 kB | 240 / 303 |
| Venice | FOSSGIS | 2.1 s | 8.2 MB | 1248 kB | 284 kB | 0 / 1876 |
| Reykjavik | FOSSGIS | 1.5 s | 2.2 MB | 712 kB | 140 kB | 264 / 1828 |
| Mexico City | FOSSGIS | 1.3 s | 1.8 MB | 592 kB | 104 kB | 99 / 1329 |

The services fail often: VK Maps answered 504 within a second or so on several of the questions. The ground took 0.3 to 1.6 s.
Not measured: the CDN, several processes, and the quarters against a real service.
