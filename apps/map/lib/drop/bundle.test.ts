import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENGINE_URL, unfit } from "./engine";

const dir = join(__dirname, "../../public/drop");
const names = readdirSync(dir).sort();
const list = JSON.parse(readFileSync(join(dir, "files.json"), "utf8")).files as Record<string, { bytes: number; sha256: string }>;

describe("the engine's folder", () => {
  it("holds exactly what its list says", () => {
    expect(names.filter((n) => n !== "files.json")).toEqual(Object.keys(list).sort());
    for (const [name, { bytes, sha256 }] of Object.entries(list)) {
      const data = readFileSync(join(dir, name));
      expect([name, data.length, createHash("sha256").update(data).digest("hex")]).toEqual([name, bytes, sha256]);
    }
  });
  it("is small", () => expect(names.reduce((a, n) => a + readFileSync(join(dir, n)).length, 0)).toBeLessThan(3_000_000));
  it("has no source, no source map and no path of a machine", () => {
    expect(names.filter((n) => !/\.(js|wasm|json|txt)$/.test(n))).toEqual([]);
    for (const n of names) expect(readFileSync(join(dir, n), "latin1")).not.toMatch(/sourceMappingURL|\/home\/|\/root\/|[A-Z]:\\Users/);
  });
  it("says that the repository's licence does not cover it", () => {
    expect(readFileSync(join(dir, "NOTICE.txt"), "utf8")).toMatch(/NOT covered by the licence of this repository/);
    for (const n of names.filter((f) => f.endsWith(".js"))) expect(readFileSync(join(dir, n), "utf8").slice(0, 200)).toMatch(/NOTICE\.txt/);
  });
  it("has a new address for a new build", () => expect(ENGINE_URL).toBe(`/drop/drop.js?v=${list["drop.js"].sha256.slice(0, 12)}`));
});

describe("what the browser must have", () => {
  it("is said in words", () => {
    const gl = function () {};
    expect(unfit({ WebAssembly: {}, WebGL2RenderingContext: gl })).toBeNull();
    expect(unfit({ WebGL2RenderingContext: gl })).toMatch(/WebAssembly/);
    expect(unfit({ WebAssembly: {} })).toMatch(/WebGL 2/);
  });
});
