# Practice pilots

From apps/map run `node scripts/practice/fleet.cjs` for JSON and `node --test scripts/practice/*.test.cjs` for regressions. In free roam pause, select Watch a test driver, then select a pilot. Drive to reclaim control.

Five city and two harbor workers run independent 60-second simulations. Each tunes steering and anticipation on training routes. Compare unseenBase with unseenCandidate before adopting anything. Harbor reversal tests traversal order only. The harness measures simulated tick outcomes, not GPU performance or human playability. Pilots use map observations and issue control inputs.

Initial local held-out comparison across five base car policies before and after street routing saw 138 vs 8 contact events and 10 vs 10 beacon finds. Learner lost one find and Courier gained one. No tuned parameters promoted. Keep validation routes fresh when iterating.
