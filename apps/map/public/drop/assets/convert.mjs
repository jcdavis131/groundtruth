// Turns planter.glb (made by open-canvas, see README.md here) into
// ../look/planter.js, in the 28-byte model layout the renderer draws cars
// and people from: position, normal, colour with a material code, limb.
//   node assets/convert.mjs        (from apps/map/public/drop)
// The GLB is five stacked boxes, y up. The lowest becomes the planter tub,
// the rest clipped topiary; both are invented street furniture, and the
// page says so. Nothing here is a real place or a real object.
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const glb = await readFile(join(here, "planter.glb"));
if (glb.toString("ascii", 0, 4) !== "glTF") throw new Error("planter.glb is not a GLB");
const jsonLen = glb.readUInt32LE(12);
const doc = JSON.parse(glb.toString("utf8", 20, 20 + jsonLen));
const binAt = 20 + jsonLen + 8;
const accessor = (i) => {
  const a = doc.accessors[i], view = doc.bufferViews[a.bufferView];
  const at = binAt + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const size = { SCALAR: 1, VEC3: 3 }[a.type];
  const read = a.componentType === 5126 ? (o) => glb.readFloatLE(o) : (o) => glb.readUInt32LE(o);
  const bytes = a.componentType === 5126 ? 4 : 4;
  return Array.from({ length: a.count * size }, (_, k) => read(at + k * bytes));
};
const prim = doc.meshes[0].primitives[0];
const pos = accessor(prim.attributes.POSITION);
const nor = accessor(prim.attributes.NORMAL);
const idx = accessor(prim.indices);
const verts = pos.length / 3;
if (verts % 8 || idx.length % 3) throw new Error(`unexpected planter shape: ${verts} vertices, ${idx.length} indices`);

// Model space: x across, y forward, z up, metres. The GLB is about 1.6 wide
// and 3.6 tall; a pavement planter with its shrub is about 1.0 by 1.65.
const SX = 0.62, SY = 0.62, SZ = 0.45;
const tub = [122, 114, 104, 50];
const greens = [[46, 78, 40, 50], [54, 90, 46, 50], [62, 100, 52, 50], [70, 110, 58, 50]];
const out = new ArrayBuffer(verts * 28);
const f = new Float32Array(out), i8 = new Int8Array(out), u8 = new Uint8Array(out);
for (let v = 0; v < verts; v++) {
  const box = Math.floor(v / 8);
  f.set([pos[v * 3] * SX, pos[v * 3 + 2] * SY, Math.max(0, pos[v * 3 + 1]) * SZ], v * 7);
  // Normals follow the same turn of axes, undone for the uneven scale.
  const n = [nor[v * 3] / SX, nor[v * 3 + 2] / SY, nor[v * 3 + 1] / SZ];
  const l = Math.hypot(...n) || 1;
  for (let k = 0; k < 3; k++) i8[v * 28 + 12 + k] = Math.round((n[k] / l) * 127);
  u8.set(box === 0 ? tub : greens[(box - 1) % greens.length], v * 28 + 16);
}
const list = (a) => [...a].join(",");
const js = `// A pavement planter with a clipped topiary shrub, kind 21: invented street
// furniture, drawn beside invented street lamps. The shape was made by
// open-canvas (local procedural generator, not model output) and turned into
// this layout by ../assets/convert.mjs; see ../assets/README.md.
const V = new Uint8Array([${list(u8)}]);
const I = new Uint32Array([${list(idx)}]);
export const planterModel = () => ({ kind: 21, vertices: V.slice(), indices: I.slice() });
`;
await writeFile(join(here, "..", "look", "planter.js"), js);
console.log(`planter.js: ${verts} vertices, ${idx.length / 3} triangles`);
