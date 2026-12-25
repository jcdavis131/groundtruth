# Live world

Live world combines a real geographic scene with the map's existing layer responses. On a computer, enter it from **Tools → Live world** at the place you want to explore. The vehicle and its handling are a simulation. The roads, building footprints and observation inputs come from their named public sources.

The browser and native Breakwater consume the same regional world frame. Each keeps its own vehicle and driving progress. A local connection sends successive browser frames to the native game; downloading a frame provides an offline snapshot.

## Connect Breakwater

Extract the Breakwater Windows ZIP and double-click **Breakwater.exe**. Its font and connection page are built in; there is no separate assets folder. The app starts its local connection and opens Arxiviq in your default browser. No Python, PowerShell, command entry or provider keys are needed. Use **Open Arxiviq** in the app to reopen the map.

On arxiviq.com, enter a live world and select **Connect to Breakwater**. Leave the small connection window open. The browser reports acknowledged updates; the native HUD shows the accepted revision, layer count and connection state. Enable the map layers you need to add their observations. Their existing source schedules determine when new data arrives.

In Breakwater, use **Cruise** to drive, **Left** or **Right** to choose a turn at a junction, and **Brake** or **Pause** to stop. **Sources** opens the layer inspector. Accept a changed map region with **Reset / join**. Losing the connection keeps the last accepted geometry and suspends observed weather effects after the connection expires. The session stays in memory and does not load campaign saves.

The built-in receiver runs on this computer at `127.0.0.1:41781`. It accepts one Arxiviq browser connection and keeps a bounded, ordered stream in memory. The browser does not send provider credentials. Closing Breakwater closes the receiver. If another app already owns that port, Breakwater shows a startup error; close the other Breakwater window or old companion and try again.

For source development, the existing Python companion and `breakwater --live-world <frame.json>` remain available. The companion's `--dev` option allows exactly `http://localhost:4183`; `--state-dir` selects a new or empty isolated session directory. These tools are not required by the Windows app.

## Geography and play

The scene service reads a bounded area of OpenStreetMap. Roads connect at shared OSM node IDs and preserve the direction of one-way roads. Building coverage contains closed building ways, not every multipolygon relation. Published height, an estimate from floor count and an unknown height remain distinct. Buildings without a height stay outlines. Road widths use explicit OpenStreetMap width tags in metres; streets without widths stay centerlines. Lane counts and road classes do not become measured pavement widths.

The original Breakwater campaign, city and saves are not used as real geography. An unavailable source or a place with no supported roads gives an unavailable scene, not a fictional replacement. This is a playable geographic model, not a road navigation service.

Roads and building footprints have independent source recovery. Buildings first use the successful road provider, then try the other supported provider if that footprint request fails. A failed primary request can use the [Dresel North America mirror](https://ovp.dresel.systems/en/) when the entire query box is within the contiguous-US terrain coverage. This backup uses daily OpenStreetMap extracts. Road and footprint receipts retain their own provider, database timestamp and retrieval time, including when they came from different providers. The panel and Breakwater identify backup footprints separately from backup roads. The operator's [privacy notice](https://ovp.dresel.systems/en/impressum.html) covers query coordinates and request metadata retained for 14 days.

Validated roads and footprints are cached independently for 15 minutes. The Vercel deployment also uses the framework's persistent Data Cache so a successful part can survive a server restart or deployment. During source trouble, the API can serve either previously retrieved part for up to 24 hours with its original retrieval date and a visible retained-data notice. Fresh roads do not erase previously validated footprints or update their source dates. A successful dated empty footprint response means no supported footprints were returned; failed reads without a usable prior result are explicitly unavailable. Buildings remain optional when neither provider nor retained data is available, so the roads and terrain can still load.

A scene already open can remain in the driving session after a refresh fails; its failure status, source dates and retained-geometry note remain visible, and its trip progress is preserved. A cold location still needs responding sources. Providers have separate cooldowns; requests, queues and body sizes remain bounded. Neither a backup nor a retained scene is described as a new live measurement. Building source receipts also travel in scene notes, preserving compatibility with the strict scene version 2 companion.

## Measured ground

In supported contiguous-US windows, a bounded USGS 3DEP bare-earth grid supplies terrain heights. The browser and Breakwater use the same samples for ground, road surfaces, building bases and the simulated car. Missing samples leave holes. Bridges, tunnels and roads with an unresolved elevated level have no measured deck surface and are excluded from driving.

Heights retain their NAVD88 reference. Four NOAA GEOID18 corner samples supply an interpolated geoid offset for approximate placement on the WGS84 globe. This does not perform a full NAD83-to-WGS84 frame or epoch transformation. Grid spacing is sampling density, not survey accuracy; individual DEM acquisition dates and source resolution are not provided by this export. These surfaces are for visualization, not surveying or navigation.

A source failure keeps previously accepted same-region terrain marked stale. Where there is no usable terrain, driving waits rather than substituting a flat ground. Width coverage is independent: a road can have a measured ground profile and still have no published pavement width.

## Updating the world

Each enabled map layer keeps its existing fetch schedule, source cache and geographic limits. The world subscribes to the same post-refinement answers as the map rather than requesting a second copy. While a world is active its source-query area is pinned, so following the vehicle does not send repeated requests for every camera movement.

The frame inventories configured layers even when they are disabled or unavailable. Moving actors, environmental conditions, geometry, analytical context, imagery surfaces and flow grids have separate roles. An imagery descriptor does not prove its tiles loaded or supply a numeric elevation. A derived position or gameplay effect does not become a published observation.

Weather observation times are normalized to UTC. If Open-Meteo refuses a request because of its quota, the service can use one fresh nearby NOAA National Weather Service station observation in US coverage. That sample retains its actual station location, publisher and timestamp and is marked partial; it is not a replacement grid. Measurements the station does not publish in comparable units remain unknown. If neither source supplies a usable sample, the world uses its stated base game handling.

Successful answers, fresh empty results, incomplete coverage, old views, settling streams, stale data and errors remain distinct. A partial or failed update cannot prove that an object disappeared. Observation dates and fetch dates are separate. Source observations can change scene conditions while the player's distance and session progress continue.

## Interfaces

`GET /api/world/scene?lon=-85.7645&lat=38.2805&radius=1000` returns the map's usual JSON envelope. Its `data` has schema `arxiviq.scene/2`: origin, bounding box, radius, source timestamp and attribution, roads with node IDs, building rings, completeness and notes. Supported radius is 250–1,500 metres; unsupported polar and antimeridian windows are rejected. No arbitrary Overpass query, source URL, owner or name search is accepted.

`GET /api/world/terrain` accepts the same region parameters and returns `arxiviq.terrain/1`. The browser attaches that terrain result to the scene in the exported frame. Grid values are north-first, row-major NAVD88 metres, with null NoData and a sample-center bounding box. GEOID18 offsets are ordered southwest, southeast, northwest, northeast.

Use the measured-terrain Breakwater package for scene version 2. The updated native reader also accepts old scene version 1 frames, which do not contain measured ground. Older native packages reject version 2 rather than treating the new fields as flat ground.

The browser's exported frame has schema `arxiviq.live-world/1`. It contains a fixed region, a local revision, generated time, layer states and safe regional objects, environmental input and the base scene. Its coordinate convention is WGS84 longitude/latitude with a local east/north/up metre projection. A Bevy consumer maps this to east/up/negative-north. Local revision order is not the publisher's release sequence.

The exchange excludes API keys, arbitrary layer payloads, click-only parcel ownership details and unrelated source text. Data volume is bounded. Missing values remain missing.

## Sources

Roads and buildings are © OpenStreetMap contributors, available under [ODbL](https://www.openstreetmap.org/copyright). The service uses the public VK Maps Overpass instance listed in the [OSM instance directory](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances). Scene replies identify the endpoint that answered and its OSM database timestamp. Other layers retain their own publisher attribution and terms. Public service availability and actual publisher update cadence determine how current a world can be.

Terrain comes from the [USGS 3DEP service](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer); geoid offsets come from [NOAA National Geodetic Survey](https://geodesy.noaa.gov/web_services/geoid.shtml). Both are US government public data. Road widths follow the [OpenStreetMap width convention](https://wiki.openstreetmap.org/wiki/Key:width), with contributor accuracy and incomplete coverage.
