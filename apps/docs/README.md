# apps/docs — Astro documents prototype (pre-install, reviewable)

Status: prepared WITHOUT installing. Nothing here runs until Cameron's
install word. Fixture data only; no real snapshot wired yet.

## Exact install proposal
- Package: `astro` **7.5.5** exact pin (latest stable 2026-12-29, MIT,
  npm registry; Astro 7 line, Rust compiler, Vite 8). Source: npm.
- Node: >=22.23.4 required; local v24.22.1 satisfies.
- Location: `apps/docs/` only — own `package.json`, own
  `package-lock.json` created by install, own `node_modules/`.
  `apps/map/package-lock.json` and map dependencies untouched; no
  workspace hoisting (repo has no root package.json workspaces).
- Command (on word): `cd apps/docs && npm install --save-exact astro@7.5.5`
- Script effects: adds dev/build/check:citations/test:harness in
  apps/docs only. No root/map scripts, CI, Vercel, or service changes.
- Rollback: delete apps/docs. Nothing else changes.

## Slice
/catalog + /state/[code] prerendered, 0 KB JS, citation/assembled strings
byte-preserved. Kill: citation diff != 0 (tools/citation-diff.mjs, 4/4
harness tests pass pre-install), candidate JS > 0, or slower docs build.
Deconflict: catalogue #421, mesh #422, night-fade #423 — disjoint paths.
