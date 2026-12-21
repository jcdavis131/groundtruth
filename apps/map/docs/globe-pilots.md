# Globe pilots

Play on the main globe spawns seven named autonomous pilots (Learner,
Courier, Drifter, Scout, Racer, Skipper, Rescue) alongside your car, all
on one shared fixed 60 Hz tick. Tap a roster name to spectate, **Drive**
to take over that vehicle in place, **Release to AI** to hand it back,
**Own car** to return the camera. Inputs clear on every switch and on
window blur.

## Hill-climbing harness

From `apps/map`:

```sh
node scripts/globe-pilots.cjs --seed 7
```

Candidate parameter perturbations are scored on train seeds, the
train-best is re-scored on disjoint holdout seeds, and the JSON report
carries `promoted: false` — nothing auto-promotes. A human reviews the
holdout comparison before adopting any parameter change in
`lib/globe/pilots.ts` (keep the harness mirror in sync; a test asserts
profile params match).
