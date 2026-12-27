# Drop in

A page that puts you on the pavement of a mapped place: streets, building outlines, water, green areas, trees and traffic signals
from OpenStreetMap, the weather there now, and the sun, moon and stars worked out for the minute. Ground heights come from USGS in the
lower 48 states, Alaska but for Hyder, Hawaii, Puerto Rico and the U.S. Virgin Islands, and from the open Terrain Tiles, good to a few metres, elsewhere or
when USGS does not answer as a visit begins. Aerial photos come from
USDA and cover the lower 48 states. It works anywhere between 80 degrees north and south. You can walk, take a car, and fly. Building fronts, unmapped
heights, road widths, the shapes of trees, signal timing, traffic and people are invented, and the page says so.

- `components/`: the engine, Rust to one plain wasm file. No bindings generator and no JavaScript libraries.
  `uni-frames` (time and coordinates), `uni-bodies` (sun, moon, planets, satellites), `uni-city` (reading a cell, streets, meshes),
  `uni-play` (walking, driving, flying, camera), `uni-life` (traffic and people), `uni-drop` (what the page calls).
- The page itself is plain JavaScript and WebGL 2: `main.js` (joins it up), `net.js` (all requests), `input.js`, `look.js` and `look/` (drawing).
- `INTERFACES.md` and `CELL3.md`: how the parts fit. The replies come from `apps/map/lib/world/cell`. `tests-data/`: saved replies and JPL Horizons tables the tests compare against. The map pieces in `tests-data/austin`, `tests-data/edinburgh`, `tests-data/hongkong` and `tests-data/venice` are © OpenStreetMap contributors, under the Open Database License: https://www.openstreetmap.org/copyright. So are the houses in `tests-data/heights.json` (middle, footprint and height, five cities); the heights under `measured` are from USGS lidar, as given out by the Overture Maps Foundation, https://overturemaps.org.

```sh
rustup target add wasm32-unknown-unknown
bash tools/build-web.sh                          # builds drop.wasm and records it in engine.json
cargo test --release                             # the engine
node tools/engine-hash.mjs                       # that neither drop.wasm nor this source changed since the last build
npm ci --prefix tools
node tools/page-test.mjs                         # requests, controls and page, with fakes, in Chrome; more tests of the page: tools/page/README.md
node tools/look-test.mjs                         # drawing, in Chrome without a graphics card
node tools/serve.mjs                             # the page here, with /api passed to the live site
node tools/drop-test.mjs out austin:30.2672:-97.7431:15   # a real place on live data, with pictures
```

The tests use the installed Chrome or Chromium; `DROP_CHROME=/path/to/chrome` names another one. On GitHub `drop-ci.yml` runs the engine's tests
and both halves of `page-test.mjs` (`net` and `page`) for every pull request that touches this folder or the page; `look-test.mjs` runs only by hand.

`data/hipparcos_bright.csv` is from the ESA Hipparcos Catalogue (1997, ESA SP-1200); `data/fetch_stars.sh` fetches it again.
