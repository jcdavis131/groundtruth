// Adapted citation-diff harness: compares citation/assembled strings and
// shipped JS between a baseline HTML dir (Next output) and candidate dir
// (Astro output). Kill criteria: citation diff != 0 or candidate JS > 0.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
export function extractCitations(html) {
  return [...html.matchAll(/<p[^>]*>([^<]*(?:Assembled|Source:|Citation)[^<]*)<\/p>/gi)].map(m => m[1].trim());
}
export function walk(dir, base = dir, out = {}) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, base, out);
    else out[relative(base, p)] = readFileSync(p, "utf8");
  }
  return out;
}
export function diffDirs(baseline, candidate) {
  const problems = [];
  for (const [file, html] of Object.entries(baseline)) {
    if (!file.endsWith(".html")) continue;
    const cand = candidate[file];
    if (cand === undefined) { problems.push(`missing ${file}`); continue; }
    const a = extractCitations(html), b = extractCitations(cand);
    if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`citation diff ${file}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  }
  const js = Object.keys(candidate).filter(f => f.endsWith(".js") || f.endsWith(".mjs"));
  if (js.length) problems.push(`candidate ships JS: ${js.join(", ")}`);
  for (const [file, html] of Object.entries(candidate)) {
    if (file.endsWith(".html") && /<script[\s>]/i.test(html)) problems.push(`candidate inline script in ${file}`);
  }
  return problems;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const [base, cand] = process.argv.slice(2);
  if (!base || !cand) { console.error("usage: citation-diff.mjs <baselineDir> <candidateDir>"); process.exit(2); }
  const problems = diffDirs(walk(base), walk(cand));
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  console.log("citation-diff clean, candidate JS = 0");
}
