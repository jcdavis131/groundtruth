# Drop in

A page that puts you on the pavement of a mapped place: streets and building outlines from OpenStreetMap, ground heights
from USGS, aerial photos from USDA, the weather there now, and the sun, moon and stars worked out for the minute. You can
walk, take a car, and fly. Building fronts, unmapped heights, road widths, traffic and people are invented, and the page says so. A reply holds at
most 1,200 buildings and 800 streets for a block of about 1 km, so dense places miss some; the page says that too.

- `components/`: the engine, Rust to one plain wasm file. No bindings generator and no JavaScript libraries.
  `uni-frames` (time and coordinates), `uni-bodies` (sun, moon, planets, satellites), `uni-city` (reading a cell, streets, meshes),
  `uni-play` (walking, driving, flying, camera), `uni-life` (traffic and people), `uni-drop` (what the page calls).
- The page itself is plain JavaScript and WebGL 2: `main.js` (joins it up), `net.js` (all requests), `input.js`, `look.js` and `look/` (drawing).
- `INTERFACES.md`: how the parts fit. `tests-data/`: saved replies and JPL Horizons tables the tests compare against.

```sh
rustup target add wasm32-unknown-unknown
bash tools/build-web.sh                          # builds drop.wasm and records it in engine.json
cargo test --release                             # the engine
node tools/engine-hash.mjs                       # that neither drop.wasm nor this source changed since the last build
npm ci --prefix tools
node tools/page-test.mjs                         # requests, controls and page, with fakes, in Chrome
node tools/look-test.mjs                         # drawing, in Chrome without a graphics card
node tools/serve.mjs                             # the page here, with /api passed to the live site
node tools/drop-test.mjs out austin:30.2672:-97.7431:15   # a real place on live data, with pictures
```

`data/hipparcos_bright.csv` is from the ESA Hipparcos Catalogue (1997, ESA SP-1200); `data/fetch_stars.sh` fetches it again.
