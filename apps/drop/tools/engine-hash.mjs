// Ties drop.wasm to the Rust it was built from, so that neither can change without the other.
//   node tools/engine-hash.mjs --write    after a build: records both hashes in engine.json (build-web.sh does this)
//   node tools/engine-hash.mjs            checks; exit 1 when they no longer belong together
// Tests are left out: they never end up in the file. Line ends are evened out, as a checkout may change them.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = ["Cargo.toml", "Cargo.lock"];
for (const e of await readdir(join(root, "components"), { recursive: true, withFileTypes: true })) {
  const path = join(e.parentPath, e.name).slice(root.length + 1).replaceAll("\\", "/");
  if (e.isFile() && !/^components\/[^/]+\/tests\//.test(path) && /\.(rs|toml|bin)$/.test(path)) files.push(path);
}
const all = createHash("sha256");
for (const path of files.sort()) {
  const bytes = await readFile(join(root, path));
  const even = path.endsWith(".bin") ? bytes : Buffer.from(bytes.toString("utf8").replaceAll("\r\n", "\n"));
  all.update(`${path}\0${even.length}\0`).update(even);
}
const wasm = createHash("sha256").update(await readFile(join(root, "../map/public/drop/drop.wasm"))).digest("hex");
const now = { sources: all.digest("hex"), wasm };
const kept = join(root, "engine.json");
if (process.argv[2] === "--write") {
  await writeFile(kept, `${JSON.stringify(now, null, 2)}\n`);
  console.log(`engine.json: ${files.length} source files`);
} else {
  const was = JSON.parse(await readFile(kept, "utf8"));
  for (const part of ["sources", "wasm"]) {
    if (was[part] === now[part]) continue;
    console.error(`The ${part === "wasm" ? "engine file" : "Rust source"} changed since the last build. Run tools/build-web.sh.`);
    process.exitCode = 1;
  }
  if (!process.exitCode) console.log(`drop.wasm belongs to these ${files.length} source files`);
}
