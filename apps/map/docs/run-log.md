# Reusing a simulated route

In the drive on the globe, accelerate to begin. Clean 100 measures straight-line displacement from the start (25 m on a boat). Hard NYC contacts with walls or another vehicle reset just that participant's attempt. The threshold is over 2 m/s normal approach. Free mode measures a sprint without contact detection. Progress and personal bests use the fixed simulation clock, per vehicle and scene. A handoff or reset starts a new segment. Spectating earns no distance.

Choose **Tools → Export GeoJSON** before exiting or changing scenes. Up to 900 samples remain in memory. Export is an explicit local download, with no route upload. The file contains simulated geographic coordinates, which may reveal which place you chose to explore.

## Consumer contract

GeoJSON FeatureCollection with schema `arxiviq.run.v1`, `simulated: true`, `tickHz: 60`, `scene` (midtown/free), `trimmed` for a rolling window. One Feature per continuous manual segment. Coordinates are longitude, latitude in degrees. Point for a single observation, otherwise LineString. Each Feature has pilot and vehicle (car/boat). All property arrays align with coordinates in order.

- ticks are simulation ticks from scene start. Use tick differences for elapsed time. The base rate is 5 Hz plus start, finish and impact events.
- speedMps is signed. headingDeg runs clockwise from north. events holds start, finish, impact or an empty string.
- gas, brake, turn and handbrake are sampled controls. A trace supports analysis and visual playback, not exact input resimulation. No altitude is measured.

Open the file in a GIS or from apps/map run:

```sh
python3 scripts/read-run.py arxiviq-midtown-run.geojson --csv > samples.csv
node scripts/playtest-seven.cjs 7
```

The second command requires Node 24. It runs seven separate NYC simulation workers and reports JSON. These are behavioral regression probes. Check actual visuals, mobile touch and subjective handling in the browser too. Midtown uses partial © OpenStreetMap contributors data, ODbL. https://www.openstreetmap.org/copyright
