import { test } from "node:test";
import assert from "node:assert/strict";
import { diffDirs, extractCitations } from "./citation-diff.mjs";
const page = (cite) => `<html><body><p>Assembled 2026-12-31</p><p>Source: ${cite}</p></body></html>`;
test("identical citations, no JS: clean", () => {
  assert.deepEqual(diffDirs({ "catalog.html": page("USGS") }, { "catalog.html": page("USGS") }), []);
});
test("citation drift fails", () => {
  assert.equal(diffDirs({ "catalog.html": page("USGS") }, { "catalog.html": page("EPA") }).length, 1);
});
test("missing page and shipped JS fail", () => {
  const p = diffDirs({ "a.html": page("X") }, { "app.js": "1" });
  assert.equal(p.length, 2);
});
test("extracts assembled + source lines", () => {
  assert.deepEqual(extractCitations(page("USGS")), ["Assembled 2026-12-31", "Source: USGS"]);
});

test("inline script and .mjs ship JS and fail", () => {
  const base = { "catalog.html": page("USGS") };
  const inline = { "catalog.html": page("USGS") + "<script>1</script>" };
  assert.equal(diffDirs(base, inline).length, 1);
  assert.equal(diffDirs(base, { "catalog.html": page("USGS"), "x.mjs": "1" }).length, 1);
});
