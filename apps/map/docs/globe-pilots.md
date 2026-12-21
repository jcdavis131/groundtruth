# Globe pilots

Play on the main globe spawns seven named autonomous pilots (Learner,
Courier, Drifter, Scout, Racer, Skipper, Rescue) alongside your car, all
on one shared fixed 60 Hz tick. Tap a roster name to spectate, **Drive**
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
