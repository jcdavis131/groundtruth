# capture — splat / photogrammetry capture slice

Lib-only slice for baking capture concepts into arXivIQ / Breakwater /
Shaft. No Next route or UI code; nothing here is imported outside its
tests yet, and no large data or model weights belong in git — this
folder holds a manifest type, arithmetic and gates only.

## Where the ideas came from (licences named)

- **LichtFeld Studio — GPL-3.0-or-later.** Concept inspiration only:
  a staged capture pipeline (source, range, mask, track, dataset,
  train, edit, export) with export targets. No code, text or assets
  were copied, linked or vendored from it, and nothing here depends
  on it.
- **WebSfM — MIT, a separate third-party project.** Lessons taken, in
  original code: badge experimental stages as experimental, predict
  peak memory before allocating, and switch from a dense Schur solve
  to iterative PCG when the predicted peak passes a stated limit.

## What `capture.ts` provides

| Piece | Rule it keeps |
|---|---|
| `CaptureProject` + `validateCaptureProject` | Source kind, camera model, georeference (GCP count, RTK flag, CRS string or null plus reason), per-stage experimental badge, methods-explained name required per stage, version-pinned tool version (floating labels and ranges refuse) |
| `canTransition` / `advanceStage` | Stages advance one step at a time, Source to Export; skipping or going backwards is refused, input never mutated |
| `evaluateQuality` | Registered ratio, reprojection error, track length and coverage gates, each with a verdict reason; an unmeasured metric is null and fails as missing, never as zero |
| `predictPeakMemory` | Peak bytes worked out before allocation, labelled `kind: "estimate"` with every input named; monotonic in images, features per image and points; solver is dense Schur under the limit, iterative PCG over it |
| `planCaptureRun` | Browser capability probe (WebGPU / WASM / workers booleans) to a local plan or an honest unsupported reason; local-first, no-upload, no silent upload fallback |
| `EXPORT_TARGETS` + `validateExport` | PLY, LAS, COPC, glTF, 3D Tiles, DEM GeoTIFF, orthophoto, COLMAP and transforms.json; provenance (source, tool, licence, date) required on every export |
| `evaluateLicenseGate` | Rejects vendoring GPL code and non-commercial weights; allows MIT tooling and assets produced by a GPL tool when provenance names the tool and licence; unnamed or unrecognised licences refuse as missing |

Computed values are estimates with named inputs, never dressed as
published figures, and no host names or addresses appear in the code.

## Tests

`capture.test.ts` (vitest, matching `lib/route-check/*.test.ts` style):
transitions and their counterexamples, missing-georeference
null-plus-reason, methods-explained and pinned-version refusal,
quality-gate counterexamples one gate at a time, memory monotonicity
across the solver switch, solver threshold, capability unsupported
reasons, licence gate, export provenance, estimate labelling.

Run from `apps/map`: `npx vitest run lib/capture`.
