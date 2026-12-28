# route-check — cheat-sheet prompts, integrated slice

Typed port of `~/workspace/cheat-sheet-upgrades-2026-12-27/groundtruth/upgrade.js`
(Cameron's word 2026-12-27: integrate the detailed prompts for the
breakwater+shaft+arxiviq builds). Source prompts: that folder's `PROMPT.md`.

| Prompt | Landed here | Deferred, and why |
|---|---|---|
| 1. Route/rewrite verifier | `verify.ts` + `verify.test.ts`, fed the real objects `next.config.ts` builds (imported in the test, assets read from `public/`), counterexample (strip `index.html`) fails `relative-assets-404` | Served status + SHA stamp from the actual deployment: a deployment observation, not a unit test; do it when a preview/prod check is run, observed vs inferred labelled |
| 2. Drafting Board / MPC surface | `contrast.ts` + `contrast.test.ts`: computed WCAG AA ratios over the existing `app/globals.css` tokens, both themes, no new CSS | The surface redesign itself: separate pass, function untouched first, before/after same POV, human 3-second comprehension (n stated) |
| 3. LUT + Core Web Vitals | `lut.ts` (identity defaults, clamped, deterministic, params recorded) and `cwv.ts` (budget + headroom; JS figure is a local budget) with tests | LUT wiring into `lib/insights/render/` + params stamped into image metadata; CWV checker as a CI/lab script against a preview URL. Neither lane was touched in this pass, to keep the footprint to one new folder while other writers and a PR batch are active |

Nothing here changes runtime behaviour: no existing file was edited, and
the modules are imported only by their tests until the deferred wiring
lands.
