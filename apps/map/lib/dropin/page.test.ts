// @vitest-environment node
// The page at public/drop, which the linter and the type checker skip: that the engine file
// belongs to the Rust source in apps/drop, that it lands on a street from a saved reply, and that every file the
// page asks for is there.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { PAGE_PATH } from "./setting";

const root = join(__dirname, "../..");
const page = join(root, "public/drop");
const saved = (name: string) => readFileSync(join(root, "../drop/tests-data/austin", name));

interface Exports extends Record<string, unknown> {
  memory: WebAssembly.Memory;
  abi(): number;
  open(lat: number, lon: number, heading: number, unix: number): number;
  alloc(bytes: number): number;
  cell_begin(cx: number, cy: number, scene: number, sceneBytes: number, terrain: number, terrainBytes: number): void;
  /** 0: there is more to do, 1: the cell stands, -1: it cannot be read. */
  cell_step(): number;
  step(dt: number, buttons: number, ahead: number, side: number, yaw: number, pitch: number, up: number): void;
  status(): void;
  message_ptr(): number;
  message_len(): number;
}

describe("the drop page", () => {
  it("is where the link goes, and has every file it loads", () => {
    expect(existsSync(join(root, "public", PAGE_PATH))).toBe(true);
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      expect(existsSync(file), file).toBe(true);
      if (!/\.(js|html)$/.test(file)) return;
      const text = readFileSync(file, "utf8");
      const asked = text.matchAll(/(?:from |import\(|new URL\(|href=|src=)"(\.\/[^"]+)"/g);
      for (const [, path] of asked) visit(join(dirname(file), path));
    };
    visit(join(page, "index.html"));
    expect([...seen].some((f) => f.endsWith("drop.wasm"))).toBe(true);
    expect(seen.size).toBeGreaterThan(12);
  });

  // build-web.sh records the hash of the source and of the file it made. This does not build again:
  // it catches one being changed without the other.
  it("carries the engine recorded for the source in apps/drop", () => {
    const said = execFileSync(process.execPath, [join(root, "../drop/tools/engine-hash.mjs")], { encoding: "utf8" });
    expect(said).toMatch(/belongs to these \d+ source files/);
  });

  it("lands on a street with that engine", async () => {
    const bytes = readFileSync(join(page, "drop.wasm"));
    const { instance } = await WebAssembly.instantiate(new Uint8Array(bytes), {});
    const e = instance.exports as unknown as Exports;
    expect(e.abi()).toBe(3);
    expect(e.open(30.2672, -97.7431, NaN, 1_798_000_000)).toBe(0);
    const put = (body: Buffer) => {
      const at = e.alloc(body.length) >>> 0;
      new Uint8Array(e.memory.buffer).set(body, at);
      return at;
    };
    const [scene, terrain] = [saved("scene.json"), saved("terrain.json")];
    e.cell_begin(-9399, 3363, put(scene), scene.length, put(terrain), terrain.length);
    let made = 0;
    while (!made) made = e.cell_step();
    expect(made).toBe(1);
    for (let i = 0; i < 60; i++) e.step(0.1, 0, 0, 0, 0, 0, 0);
    e.status();
    const status = JSON.parse(new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.message_ptr() >>> 0, e.message_len())));
    expect(status).toMatchObject({ placed: true, mode: "walk", cells: 1 });
    expect(Math.abs(status.lat - 30.2672)).toBeLessThan(0.001);
    // Downtown Austin stands about 150 m above sea level; a flat or misread ground would be near 0.
    expect(status.z).toBeGreaterThan(130);
    expect(status.z).toBeLessThan(180);
  });

  it("names its sources and says what is invented", () => {
    const text = readFileSync(join(page, "sources.txt"), "utf8");
    for (const name of ["OpenStreetMap contributors", "Geological Survey", "NAIP", "Open-Meteo", "Hipparcos", "INVENTED"]) expect(text).toContain(name);
  });
});
