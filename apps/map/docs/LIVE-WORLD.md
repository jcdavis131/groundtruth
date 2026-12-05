# Live world

Live world combines a real geographic scene with the map's existing layer responses. Enter it from **Tools → Enter live world** at the place you want to explore. The vehicle and its handling are a simulation. The roads, building footprints and observation inputs come from their named public sources.

The first runtime is the arxiviq browser map. The JSON frame is the exchange boundary for a later native Breakwater consumer; a downloaded frame alone is not a continuously connected native game.

## Geography and play

The scene service reads a bounded area of OpenStreetMap. Roads connect at shared OSM node IDs and preserve the direction of one-way roads. Building coverage contains closed building ways, not every multipolygon relation. Published height, an estimate from floor count and an unknown height remain distinct. Any display height used for an unknown building is illustrative.

The original Breakwater campaign, city and saves are not used as real geography. An unavailable source or a place with no supported roads gives an unavailable scene, not a fictional replacement. This is a playable geographic model, not a road navigation service.

## Updating the world

Each enabled map layer keeps its existing fetch schedule, source cache and geographic limits. The world subscribes to the same post-refinement answers as the map rather than requesting a second copy. While a world is active its source-query area is pinned, so following the vehicle does not send repeated requests for every camera movement.

The frame inventories configured layers even when they are disabled or unavailable. Moving actors, environmental conditions, geometry, analytical context, imagery surfaces and flow grids have separate roles. An imagery descriptor does not prove its tiles loaded or supply a numeric elevation. A derived position or gameplay effect does not become a published observation.

Weather observation times are normalized to UTC. If Open-Meteo refuses a request because of its quota, the service can use one fresh nearby NOAA National Weather Service station observation in US coverage. That sample retains its actual station location, publisher and timestamp and is marked partial; it is not a replacement grid. Measurements the station does not publish in comparable units remain unknown. If neither source supplies a usable sample, the world uses its stated base game handling.

Successful answers, fresh empty results, incomplete coverage, old views, settling streams, stale data and errors remain distinct. A partial or failed update cannot prove that an object disappeared. Observation dates and fetch dates are separate. Source observations can change scene conditions while the player's distance and session progress continue.

## Interfaces

`GET /api/world/scene?lon=-85.7645&lat=38.2805&radius=1000` returns the map's usual JSON envelope. Its `data` has schema `arxiviq.scene/1`: origin, bounding box, radius, source timestamp and attribution, roads with node IDs, building rings, completeness and notes. Supported radius is 250–1,500 metres; unsupported polar and antimeridian windows are rejected. No arbitrary Overpass query, source URL, owner or name search is accepted.

The browser's exported frame has schema `arxiviq.live-world/1`. It contains a fixed region, a local revision, generated time, layer states and safe regional objects, environmental input and the base scene. Its coordinate convention is WGS84 longitude/latitude with a local east/north/up metre projection. A Bevy consumer maps this to east/up/negative-north. Local revision order is not the publisher's release sequence.

The exchange excludes API keys, arbitrary layer payloads, click-only parcel ownership details and unrelated source text. Data volume is bounded. Missing values remain missing.

## Sources

Roads and buildings are © OpenStreetMap contributors, available under [ODbL](https://www.openstreetmap.org/copyright). The service uses the public VK Maps Overpass instance listed in the [OSM instance directory](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances). Scene replies identify the endpoint that answered and its OSM database timestamp. Other layers retain their own publisher attribution and terms. Public service availability and actual publisher update cadence determine how current a world can be.
