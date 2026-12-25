# Globe pilots

**Drop in → Hudson**, or the link `/?play=hudson`, opens a drive on the main globe. The drive
spawns seven named autonomous pilots (Learner, Courier, Drifter, Scout,
Racer, Skipper, Rescue) alongside your car, all on one shared fixed
60 Hz tick. Tap a roster name to spectate, **Drive**
to take over that vehicle in place, **Release to AI** to hand it back,
**Own car** to return the camera. Inputs clear on every switch and on
window blur.

## Hill-climbing harness

Primary globe tuning command, from `apps/map` on Node 24:

```sh
node scripts/globe-workers.cjs 7
```

Real `worker_threads` (one per pilot) running the exact live policies
from `lib/globe/pilots.ts` + `drive.ts`, all eight vehicles, 4 m
proximity events, JSON report with `promoted: false` — no automatic
promotion. Repeat runs with the same seed are deterministic.

Legacy: `node scripts/globe-pilots.cjs --seed 7` is the earlier
serial-CPU mirrored approximation (Promise.all over a synced copy of
the policy equations). Prefer globe-workers for tuning decisions.

Candidate parameter perturbations are scored on train seeds, the
train-best is re-scored on disjoint holdout seeds, and the JSON report
carries `promoted: false` — nothing auto-promotes. A human reviews the
holdout comparison before adopting any parameter change in
`lib/globe/pilots.ts` (keep the harness mirror in sync; a test asserts
profile params match).

## NYC traffic and free driving

**NYC traffic** in the drive HUD: five car pilots plus your car drive the real
Midtown road graph and Skipper/Rescue patrol a constrained Hudson River
channel in distinct hulls (inertia, drag, wide turns). Roads and
building footprints come from the georeferenced practice scene
(`public/practice/midtown.json`, anchored at lon -73.98553, lat
40.75856): © OpenStreetMap contributors, ODbL
(https://www.openstreetmap.org/copyright), partial coverage — closed
building ways only, multipolygon relations omitted, road subset with
possibly incomplete access/traffic rules, centerlines where widths are
unknown. Building collision, vehicle-vehicle impulses, proactive
braking, separation and stall escape run on the shared fixed tick.
**Free here** in the drive HUD restarts the fleet free-driving at the
current camera centre anywhere on the globe; **NYC traffic** returns.
Limitations: no traffic signals/right-of-way, lane discipline is
centerline following (one-way respected in routing), boats follow a
defined safe-channel polyline rather than surveyed navigation data,
and collision shapes are circles vs footprint segments.

Hourly NYC traffic harness: `node scripts/globe-workers.cjs nyc 7 180` runs the actual traffic engine on midtown.json (report-only, promoted false); plain seed form keeps legacy pilot tuning.
