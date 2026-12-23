# `GET /api/world/block`: the city in 400 m squares

Drop in builds a city from these. One square is one URL, the same for every visitor, so the CDN keeps it and
the public map and height services are asked once for everyone. Answers 404 unless the build has `DROP_IN=1` (and no `BREAKWATER_ORIGIN`)
(`lib/dropin/setting.ts`). CORS is open, no key.

## Ask

| URL | Gives | Usual wait, first visitor |
|---|---|---|
| `/api/world/block?epsg=32614&bx=1552&by=8372` | map elements **and** the first ground | the map service: seconds |
| `...&stage=first` | the first ground alone, from the worldwide terrain tiles | well under a second |
| `...&stage=fine` | the fine ground alone, from USGS 3DEP where it covers | 1 to 25 s |
| `/api/world/block?epsg=32614&fx=310&fy=1674` | the skyline: what stands high in a square of 2 km, small enough for a whole horizon | the map service, after every landing that waits |
| `/api/world/block?near=NE&epsg=32614&bx=1552&by=8372&ahead=3` | which squares to ask for next, in order; no data | none, pure arithmetic |

- `epsg`: WGS84 UTM zone, 32601 to 32660 north, 32701 to 32760 south.
- `bx`, `by`: whole numbers. The square is `[bx*400, bx*400+400] x [by*400, by*400+400]` metres in that zone
  (southern zones keep the 10,000,000 m false northing). `bx = floor(easting / 400)`, `by = floor(northing / 400)`.
- `fx`, `fy`: the same with 2,000 m instead of 400. `stage`, `near`, `bx` and `by` do not go with them.
- Up to half a degree past the zone's edge is allowed, so that a walk may cross it in one frame. Latitude 80 S to 84 N.
- `near`: `N NE E SE S SW W NW` (grid directions) or `here`. `ahead`: 1 to 6 squares, default 2.
- Anything else in the query, a number written another way (`+5`, `05`, `5.0`) or a parameter twice is a 400.
  There is no way to ask by free coordinates.
- One square has one address: the forms above, with the parameters in that order, plain digits and no default written out.
  The same question in another order or with escaped digits is a 308 to it, so nobody gets round the CDN by turning a query about.

A good order for an arrival: `stage=first` and the plain URL together, then `stage=fine`, then the list from `near`, and the
skyline last, nearest and most looked at first.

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
      { "what": "map", "why": "limit", "note": "..." }    // what: map | ground; why: limit | source (doubtful or missing)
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

**Great waters.** Sydney Harbour, Port Jackson or Lake Michigan is one relation of 200 to thousands of members, too large to send.
A square gets it as `{ "type": "relation", "id", "tags", "members": [...], "inside": true }`: only its shore lines within 1.2 km
of the square, and `inside`: does the square's middle lie in this water? From there on every crossing of a line changes
sides, so islands stay dry and neighbouring squares agree along their border. `members` can be empty: water all round and no shore
near. Without `inside` a relation is whole, as any other. The side is worked out here, from the map service's own answer for the
middle of the group and the lines between. Only its "in the water" is believed: that it names no water proves nothing, because one
broken line anywhere on a shore takes the whole water's area away. Then the houses and streets around tell the side (in the skyline
the tall buildings); with fewer than five of them the water is left out and the square is `partial` with a gap `map`/`source` that
says so, for an hour. Sea that is mapped by its coast line
(San Francisco Bay, New York harbour) comes as `natural=coastline` ways, with water on their right-hand side: every stretch within
1.2 km of the square, also when it does not touch it, so that no line ends before the next one goes on.

**Age of the map**: `releasedAt` in the first receipt is the date of the service's copy. Up to 30 days old it is taken as
today's map. An older one is used only when no service has a newer one; it is marked with a gap `map`/`source` that names
the date and kept for an hour. A copy older than a year, or dated in the future, is refused: the answer is then a 502 that
says so. On 23 December 2026 the copies of Dresel Systems and VK Maps were one day and some minutes old (MEASURED).

**`ground`** is `null` when the plain URL has the map but the terrain tiles failed (gap `ground`/`source`): ask `stage=first`
again. `stage=fine` outside the surveyed area answers at once with `status: "none"`, `cm: null`, `baseM: null`.
Inside it, a picture that holds only "no data" gives the same `none` with a gap `ground`/`source`, kept for an hour: it can be
the sea or the land next door, or a survey that is out of order today. Either way the first, worldwide ground stays in use.
The first ground is computed here from the tiles, so its receipt is an `estimate` that names them.

**`near`**: `data = { schema: "arxiviq.block-list/1", epsg, bx, by, near, ahead, blocks: [{ bx, by, ring, url }] }`,
most urgent first, `ring` = squares away from the centre. The first entries fall in different 800 m groups on
purpose: the service reads the map in groups of 2 x 2 squares, so the rest of a group then answers at once.

## The skyline (schema `arxiviq.block-far/1`)

```jsonc
{
  "schema": "arxiviq.block-far/1",
  "epsg": 32618, "fx": 292, "fy": 2253,
  "origin": [584000, 4506000], "sizeM": 2000,  // south-west corner, metres in the zone
  "bbox": [-74.01, 40.70, -73.98, 40.72],
  "status": "ready", "gaps": [], "observedAt": "2026-12-23T07:00:00Z",
  "tallM": 28,                                 // everything mapped as an outline this high or higher is here
  "unitM": 0.1,
  "water": { "stepM": 25, "n": 81, "bits": "AAD/...", "tide": "" },  // or null: the map does not tell
  "things": [
    { "id": "w5", "tags": { "building": "office", "height": "210" }, "line": [120, 340, 400, 0, 0, 300, -400, 0] },
    { "id": "r7", "tags": { "building": "yes", "height": "90" }, "outer": [[100, 100, 500, 0]], "inner": [] },
    { "id": "w8", "tags": { "highway": "primary", "bridge": "yes" }, "path": [5000, 10000, 10000, 0], "wet": [[300, 800, 1]] }
  ]
}
```

- A thing is a building, a part of one, a tower, mast, chimney, lighthouse, silo, water tower, obelisk or a bridge's pylon that is
  mapped as an outline. It is in when the map gives it 28 m of height, 8 floors of an office, shop, hotel or public building, or 9 of any other, with all of its parts, low ones too: only with
  them can a reader tell which part replaces the outline. So a tower far away is built from the same tags as near by, and
  nothing changes shape when the near square takes over.
- Lines are whole decimetres: the first point from the square's south-west corner, each next one from the point before.
  `line` is a closed outline without its last point; `outer` and `inner` are the lines of a relation, to be joined by the reader.
- A bridge that crosses 80 m of water or more comes with every way it hangs on, up to 800 m onto the land and 1,500 m beyond the group: `path` is
  its middle line, open, written like `line`, and `wet` lists from where to where it runs over water, in metres along it, with 1 where that
  water has a tide. How high it hangs is not on the map; the reader works it out from the whole chain. So the chain is in every square it
  passes through, and a reader draws only what lies in the square at hand. A pylon is sent only with its bridge: alone it is a block in the river.
- `water` says for a grid of 81 x 81 points every 25 m, both edges included, which of them lie in water: one bit a point, row by
  row from the south-west corner, the lowest bit of a byte first, as base64. `bits: ""` means dry everywhere. `tide`, in the same form,
  marks those of them that are sea or that the map gives a tide, a harbour, a bay or a dock: their level is that of the sea, unless all
  the land around lies high above it, as at the Great Lakes. How high any other water lies is not told: the reader takes it from the
  ground, on a border only from the heights on that border, so that both squares come to the same level. Which points are wet is worked out
  here from the shores on the map (`shore.ts`), so its receipt is an `estimate`. A pond with a shore of less than 600 m is not in it.
  It is `null` where the map gives no coast, no water, no building and no street on land, as on the open sea (a bridge proves nothing), and, with a
  gap `map`/`source`, where the side of a great water is not told or the coast breaks off. Gaps of up to 60 m in an outline are closed. A
  water whose outline stays open is left out, and a gap `map`/`limit` says so.
- A thing with an outline is in the square that holds its middle, and in no other. No names.
- NOT IN IT: a building without height and floors on the map, and a mast or chimney that is only a point.
- One square is 900 kB of text at most. In a fuller one the lowest buildings go first, and a gap `map`/`limit` says up to what height. The fullest
  one measured, in Midtown Manhattan, has 543 kB, 108 kB packed.

## Failure and caching

| Status | Meaning | `cache-control` |
|---|---|---|
| 200 `ready`, or `partial` with every gap `why: "limit"` | will not get better by asking again | `public, max-age=3600, s-maxage=604800, stale-while-revalidate=2592000` |
| 200 `partial`, an old copy of the map, one without a great water whose side is not told, or a survey without one height | usable but doubtful | `public, max-age=300, s-maxage=3600` |
| 200 `partial` with any other gap `why: "source"` | a source did not answer; the rest is good | `no-store` |
| 200 skyline `ready`, or cut short by its size | towers rarely move | `public, max-age=86400, s-maxage=2419200, stale-while-revalidate=2592000` |
| 200 skyline from an old copy of the map, empty where one service knows not even a street, or without its water because its side is not told or the coast is broken | usable but doubtful | `public, max-age=300, s-maxage=3600` |
| 308 + `Location` | the same square under its one address | `public, max-age=86400` |
| 400 | the query is not one of the forms above | none |
| 404 | the build has Drop in switched off | `no-store` |
| 429 `{ error, retryAfterS }` + `Retry-After` | this address has several new squares on the way, or has used its allowance | `no-store` |
| 503 `{ error, retryAfterS }` + `Retry-After` | the queue is full, or the sources rest or have given their share for now | `no-store` |
| 502, 504 `{ error, retryAfterS }` | the sources failed or were too slow | `no-store` |

A visitor may cause 24 new readings at once and then one every 4 s, and over a longer time 96 and then one every 25 s (a group
of the map or the fine ground is one). The first ground has an allowance of its own, four times as many, so it never uses up what
the map needs; it still counts for the visitor's place in the queue. A group of the skyline is one too, but it is only given while the visitor has more than half of the
first allowance left, so that a horizon never uses up what the next street needs. Squares already built cost nothing, and neither does a
question that no service was asked. `429` says when the next one is free, and it is each visitor's own: whoever joins a
question that somebody else asked first never gets that person's refusal. A visitor is an IPv4 address or an IPv6 network
of the size one home line has (/64). All lines of one larger network (/48) share a second, coarser allowance, that of 4 visitors,
for the first ground too, and hold at most 8 of the 16 waiting places, because one person can have all 65,536 of them.

Phones of one operator share such a network as well, so in the queue it sets nobody back as long as it has had no more than an
eighth of everything read lately (a quarter of an hour). A network that has had more waits as one visitor who has had a quarter
of it: in a busy hour one person with borrowed lines gets that eighth and no more. Places held by neighbours (the same /48, or
the same 256 IPv4 addresses) count too, four of them like one of the visitor's own.

The two older routes `/api/world/scene` and `/api/world/terrain` tell the host's CDN how long a complete answer may be
repeated (`Vercel-CDN-Cache-Control`, never longer than the server itself would repeat it) only in a build with
`DROP_IN=1`. Without it they answer as they did before.

A failing source is never an empty city: when no map service gives a usable answer the plain URL is an error, not `elements: []`.

## How it is made

| File | Does |
|---|---|
| `grid.ts` | UTM, the strict request, the `near` list. No server imports: a page may use `toUtm`, `utmZone`, `nearBlocks` |
| `osm.ts` | the question to the map services, a strict reading of the answer, the cut into squares |
| `far.ts` | the skyline: its question, reading and cut |
| `span.ts` | its bridges over wide water |
| `shore.ts` | where the water is on the horizon |
| `ground.ts` | readers for the two height files, the smoothing, the cut into squares |
| `sources.ts` | who is asked, when, how often; racing, resting, giving up |
| `service.ts` | what is remembered, one visitor's share, the reply |

The map and both grounds are read in groups of 2 x 2 squares (800 m), so a new place costs a quarter of the questions.
In the area where the site already uses Dresel Systems' copy that service is asked first and VK Maps after 3 s of silence;
elsewhere VK Maps first, then overpass-api.de. Each has one question of ours at a time per server process. A square too
crowded for its group is asked alone. The skyline is read in groups of 2 x 2 of its squares (4 km), one question each.

**The skyline never delays a landing.** Its question starts only when no square of a street is waiting for that
service, and either another map service is idle as well and the ceiling below has some to spare, or the tenth is not used up. If a landing then wants the service it is using, the
question is broken off and asked again later. So that a busy city gets its skyline too, a tenth of each service's hour is the
skyline's own, still behind every landing that waits for that service. At most 6 of them wait, one for each visitor, 20 s at most; then the answer is 503 and
the page goes on without that part of the horizon.

## Load

The map services are run by volunteers or given away. The browser never asks them; this route does, and this is what it sends.

**Per square**, by reading the code and by its tests:

| | Map services | Elevation server | Terrain tiles (open data on S3) |
|---|---|---|---|
| Warm: the CDN has the address | 0 | 0 | 0 |
| Not at the CDN, but its group is in the process or in Next's shared cache | 0 | 0 | 0 |
| Cold group of 4 squares | 1 question; a 2nd to another service after 3 s of silence, only on an idle lane and while more than half of that service's burst is left; at most 6 when everybody fails | 1 with `stage=fine`, at most 3 | 1 to 4 files |
| Cold group of the skyline, 4 squares of 2 km | 1 question | 0 | 0 |
| Landing, 3 x 3 squares, all cold | 4 groups, so 4 to 8 | 4 | 4 to 9 files |

**Lifetimes.** A good answer stays a week at the CDN and is then served for up to 30 days more while one request renews it
behind; an hour in the browser. A doubtful one stays an hour, an unsure or failed one is never kept (a failure is remembered
in the process for 8 s). The same holds for the group in the process, and a doubtful one is not shared between servers. A good group stays a week in the process (96 MB, oldest out first) and in Next's shared cache. The skyline stays four weeks in all of these places.

**One question for all.** Everybody who asks for the same group while it is being read waits for the same question. That
holds within one server process; two processes can ask the same thing at the same time.

**Back-off.** After a 429 a service is left alone for as long as its `Retry-After` says (15 minutes at most), and for 60 s
when it says nothing. After a 502, 504 or silence it rests 4, 12 and then 36 s each time, which is one small question
in 36 s to a service that is away and no long wait for the visitor once it is back; refusals that name no time go on to 300 s. Other questions go to the
other services meanwhile, or are answered 503 with the time to come back.

**Ceiling per process, whatever comes in** (`LIMITS` in `sources.ts`): in any hour at most 360 requests each to Dresel Systems
and VK Maps, 120 to overpass-api.de and 360 to the elevation server; a sixth of that at once, the rest spread evenly.
One request at a time per map service, 2 s apart. The basis: overpass-api.de asks its users to stay under about 10,000
requests and 1 GB a day (its [manual](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html), read on 23 December 2026). 120 an hour is 2,880 a day, and at some 200 kB packed for a group 0.6 GB (ESTIMATED). VK Maps
says that it has no request limit at present, and we know of no number from Dresel Systems; 360 an hour, one every 10 s, is our own choice, about what one patient user of one lane
can cause. The ceiling holds per process: with several processes at work the services see that many times more.

**Beside the live page at `/drop`.** That page reads `/api/world/scene`, which asks Dresel Systems and VK Maps too, through the
same gates of `lib/server/upstream.ts`: 2 s between two questions of both routes together, and a 429 to either closes the gate for
both. Its questions count against the same hour, for at most half of what comes back to this route. It is never refused for our
sake, so it has no ceiling of its own here. This route does not stand in line at a gate, so a street question of the live page
waits 2 s for us at most. When `/api/world/scene` meets a 429 or a 5xx it closes the gate for 60 s; this route then asks the next
service and does not count that as a failure. What is left: each route has a lane of its own, so a service can have two questions
of ours in work at once. The live page's heights (`/api/world/terrain`, and the browser itself) go to the same elevation server
through another gate and are not in the 360. SIMULATED in `shared.test.ts`, with the real gates and made-up services.

**One visitor** holds at most 4 of the 16 waiting places. Who has had little comes first, so a landing goes before the next
street of somebody who is there already, and in a full queue takes the place of the last such question. Four places held by
others in the same network (an IPv6 /48 or 256 IPv4 addresses) weigh like one of the visitor's own, so one provider's many
addresses cannot shut the queue for somebody from elsewhere. Sixteen addresses in sixteen networks still can: nothing tells them
from sixteen visitors. The line for the fine ground (2 at work, 8 waiting) has the same rule, and a question that has waited 33 s
there is sent back with a 503, unasked and free, because its answer would come too late. When only the share
of the hour is used up a question waits for the next bit of it, 44 s at most, and is then answered 503.

**Names of districts** (`/api/world/district`, `lib/world/district.ts`) come from OpenStreetMap's Nominatim, where people who
search for an address stand in the same line of one question in 1.1 s. So a name is asked for an 800 m square and kept for a month,
only when that line has been free for 2 s, and at most 120 times an hour per process, 20 of them at once. SIMULATED on 23 December
2026: ten minutes, everybody at 50 km/h, a person searching every 20 s, a made-up service that takes 0.3 s, one process. Each cell
is the range of two cases, all in the 13 places the page offers and each in a place of their own.

| Drivers | Before: questions | mean / longest search | refused of 30 | Now: questions | mean / longest search | refused |
|---|---|---|---|---|---|---|
| 10 | 202 | 0.3 / 0.5 s | 0 | 36 | 0.3 / 1.4 s | 0 |
| 25 | 489 to 503 | 2.2 / 4.2 s | 0 | 35 to 36 | 0.3 / 0.4 s | 0 |
| 50 | 519 to 534 | 16 / 20.3 s | 3 | 36 | 0.3 / 1.4 s | 0 |
| 100 | 523 to 536 | 17 / 20.3 s | 2 to 4 | 36 | 0.3 / 0.4 s | 0 |
| 170 | 525 to 536 | 17 / 20.3 s | 3 to 4 | 36 | 0.3 / 0.4 s | 0 |

The price: of 170 drivers 154 saw a name in those ten minutes in the 13 places, and 75 where nobody had driven before. The
others read the street alone. The squares' own map data cannot give the names: 44 recorded answers hold no district (MEASURED),
because the question asks only for what is drawn.

**1,000 visitors in an hour, one process** (SIMULATED on 23 December 2026: the real code with made-up services that take 4 to
13 s, a tenth of them 10 s more, and fail 15 % of the time; each visitor asks for 3 x 3 squares, three at a time, and a third of
them drives on for 18 more; the requests of 68 minutes are counted):

| Where they land | Requests to Dresel / VK / FOSSGIS / 3DEP | Own square there within 10 s | 30 s | 4 min |
|---|---|---|---|---|
| 90 % in the 13 places the page offers | 260 / 362 / 120 / 352 | 93 % | 100 % | 100 % |
| the same, services failing half the time | 190 / 175 / 117 / 251 | 87 % | 90 % | 92 % |
| 70 % there, 30 % anywhere else | 373 / 369 / 124 / 371 | 73 % | 93 % | 98 % |
| everybody in a place of their own | 383 / 381 / 128 / 377 | 2 % | 17 % | 46 % |

One run each; the last digits move by a few with every change of the dice.

**The same with the skyline** (SIMULATED, one run each: after the landing every visitor also asks for the 21 squares of 2 km around,
one at a time, and gives up on one after 6 refusals):

| Where they land | Skyline questions sent | Skyline squares wanted / delivered | Own square there within 10 s | 30 s | 4 min |
|---|---|---|---|---|---|
| 90 % in the 13 places the page offers | 49 | 21,000 / 4,105 | 93 % | 100 % | 100 % |
| the same, services failing half the time | 7 | 18,417 / 78 | 82 % | 85 % | 88 % |
| 70 % there, 30 % anywhere else | 2 | 20,727 / 8 | 75 % | 95 % | 99 % |
| everybody in a place of their own | 5 | 8,988 / 5 | 2 % | 15 % | 43 % |

So at 1,000 visitors in the first hour of an empty server the horizon stays bare for most. The skyline is kept for four weeks, and the
famous places fill first: at a tenth of the hour, 84 questions, the 13 places with 9 groups each take under two hours (ESTIMATED).
So 1,000 an hour is fine while most go where others have been, and the services never see more than the ceiling. A thousand
people each in a different unvisited place is more than free services can be asked for: fewer than half of them would get a city.
The remedy for that is a map copy of our own, not a higher ceiling.

NOT MEASURED: how the host's CDN keeps these answers, how many processes the host starts, and what the services think of it.

## Measured, 23 December 2026

The handler called in one process against the real services, one question at a time with pauses, nothing remembered at
the start. Sizes are gzip. One run each, on a shared machine: these are samples, not promises.
The services themselves had met some of these questions less than an hour before, so they may have answered from
their own memory: certainly the fine ground of San Francisco and Miami, whose 1 s is not a cold time.
Later that day the question was widened (quays, towers, squares, other rails); two single checks of the wider one: London
1.7 s through FOSSGIS, 733 elements; Chicago 15.1 s through Dresel Systems, 686 elements.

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

The skyline's question was asked once as it stands, for the 4 km round the Chicago river mouth, through Dresel Systems: 13.7 s, 1.2 MB
from the service, 720 elements; its four squares hold 220, 190, 0 and 0 things and take 13.5, 9.4, 0.1 and 0.1 kB, and the water grid
takes 48 ms to work out. The same question for Hong Kong got no answer: the connection to FOSSGIS was cut.
With bridges, the wider net of 28 m and 8 floors, and the higher limit, three groups were asked once each through Dresel Systems:

| 4 km round | Answer | From the service | Fullest square: things, text, gzip | Bridge ways in the four squares |
|---|---|---|---|---|
| the tip of Manhattan | 14.8 s | 3.3 MB | 1,676, 413 kB, 76 kB | 3 |
| the Brooklyn and Manhattan Bridges | 19.7 s | 4.7 MB | 730, 165 kB, 34 kB | 240, 39 kB of text |
| Midtown Manhattan | 21.9 s | 10.6 MB | 2,771, 543 kB, 108 kB | 1 |

Sydney (504) and Hong Kong (403) got no answer from VK Maps at that hour. Sydney answered later the same day, at 19:33 and 19:34 UTC,
through VK Maps (MEASURED, looked at as data, not as a picture): the skyline group 83/1563 in 9.4 s and 1.8 MB, with the harbour wet and
tidal in its right shape, no water left out, and the Harbour Bridge as 51 ways with both of its 89 m pylons; the near squares in 11.3 s
and 936 kB, all four in the harbour (`inside: true`), with 88 to 99 shore lines each.

The public services fail often. Sao Paulo and Nantes got errors (502, 503, 504) on the first run, when VK Maps and
overpass-api.de failed together, and answered on a later one; the row shows the later one. 3DEP gave up on some groups
after 10 s and answered the same address on a later call. The page must expect an error, wait `retryAfterS` and ask again.
What the CDN keeps has not been measured: that needs a deployment.
