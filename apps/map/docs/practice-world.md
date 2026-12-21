# On-demand practice worlds

Keep the road graph in charge of practice. A player should be able to finish the same route with visual effects disabled. This makes a recorded run useful for comparing renderers and protects steering, scoring and replay from network or graphics failures.

## Browser architecture

1. **Choose an area.** Start with the bundled example, a scene passed from Live World in the current tab, or an explicit request for a centre and radius (250–1,500 m). The requested coordinates go to the map service. Keep run files, local clips and camera state on the device.
2. **Load a bounded scene.** The browser requests `/api/world/scene` and `/api/world/terrain` in parallel. Validate the returned area, schema, geometry limits and publisher records. Share identical pending requests, cancel superseded areas and reject stale responses. A terrain failure leaves roads usable. After streets arrive, terrain has at most 1.5 seconds to finish.
3. **Build the route locally.** Use OpenStreetMap roads and footprints for the WebGL 2 3D view. Generate road surfaces and building shapes around the guided route on a flat practice plane. Show optional USGS elevation as a separate profile with gaps for missing samples. Keep estimated heights and measured elevations distinct. Preserve attribution, retrieval times, source dates when available and incomplete-data warnings.
4. **Add optional motion.** The `worldfx.js` layer draws synthetic effects or a locally selected JSON clip. Cap input at 2 MiB and 4,096 Gaussian records. Validate time intervals, motion, scale, orientation and opacity before playback. Keep source, license and content type visible. Reject invalid clips without interrupting practice. No clip uploads. The existing desktop bridge stays a separate, user-initiated action in Live World.

## Playing and testing

Open `/practice/index.html?play=1&view=3d` and append `&scene=harbor` for the boat. Select **Scenes → Generate a world** to request another place. Choose **3D · Settings → Try 4D lights** to add synthetic anisotropic Gaussians. The clip format uses east/up/south metres, ground at zero, a matching origin and a looping run clock. The synthetic markers are authored locally. No reconstruction model runs here.

The browser indexes roads and walls in 96 m cells, prioritizes the current position and two seconds ahead along the route, and frees inactive buffers before uploading up to six pages per frame. Static vertices are capped at 16 MiB and 96 pages. These limits exclude source data, framebuffers and dynamic objects. Frame spacing controls pixel count. Use **F** for a local report. Run `node --test apps/map/scripts/practice/*.test.cjs` from the root for deterministic CPU traces. The 35 m/s streaming test adds synthetic shore objects to exercise eviction on a normally empty water course.

## What the research supports

These are published author measurements and research directions. Browser performance on practice routes remains to be measured.

| Study | Evidence and design decision |
| --- | --- |
| [ReconDrive, March 2026](https://arxiv.org/html/2603.07552v1) | Across 14 selected nuScenes validation scenes, the authors report 15 seconds per scene and 23.99 dB novel-view PSNR on H800 hardware. Run reconstruction offline. Vehicle footage leaves waves and wakes untested. |
| [PD-4DGS, May 12, 2026](https://arxiv.org/html/2605.11427v1) | Seven DyCheck scenes averaged 0.436 MB for a static base and about 6.9 MB fully refined. Try loading motion after geometry. The paper estimates transfer latency, leaves outdoor scale open and specifies a planned noncommercial research license for code. |
| [Mobile-4DGS, October 10, 2026 revision](https://arxiv.org/html/2610.05289v2) | Table IV reports 47 FPS and 3.8 MB storage on N3DV, measured offscreen after warm-up on iPhone 14. Test separate static and moving layers under real browser load. |
| [TimeResGS, December 10, 2026](https://arxiv.org/abs/2612.16838) | Local time anchors and fading opacity may improve slow-motion replay. Evaluate trailing and temporal continuity before adopting nonlinear motion. |

## Gates before streaming captured scenes

- Record capture permission, redistribution rights, redaction status, coordinate frame, time base, conversion version and content digest. Block publication when rights are unresolved.
- Compare geometry alone, synthetic effects and authorized captures on identical driving and boating traces. Test cold and warm caches, abrupt reversals, throttling, offline recovery and low-memory devices. Report time to control, p95 frame time, peak resident memory, transferred bytes and visual gaps.
- Require identical route outcomes, zero duplicate in-flight chunk requests and successful fallback after eviction or corrupt data. Set device budgets from the baseline before rollout. Review held-out views for ghosting and missing geometry, especially at intersections and shorelines.
