// Height files of the kinds the services send, written by hand for the tests.
import { deflateSync } from "node:zlib";

/** A PNG with one filter type per row, written by hand. */
export function png(size: number, rgb: (x: number, y: number) => [number, number, number], filter = (y: number) => y % 5): Uint8Array {
  const row = size * 3;
  const plain = new Uint8Array(row * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) plain.set(rgb(x, y), y * row + x * 3);
  const out = new Uint8Array((row + 1) * size);
  for (let y = 0; y < size; y++) {
    const f = filter(y);
    out[y * (row + 1)] = f;
    for (let i = 0; i < row; i++) {
      const at = (dx: number, dy: number) => (i - dx < 0 || y - dy < 0 ? 0 : plain[(y - dy) * row + i - dx]);
      const [a, b, c] = [at(3, 0), at(0, 1), at(3, 1)];
      const q = a + b - c;
      const paeth = Math.abs(q - a) <= Math.abs(q - b) && Math.abs(q - a) <= Math.abs(q - c) ? a : Math.abs(q - b) <= Math.abs(q - c) ? b : c;
      out[y * (row + 1) + 1 + i] = plain[y * row + i] - [0, a, b, (a + b) >> 1, paeth][f];
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const c = new Uint8Array(12 + data.length);
    new DataView(c.buffer).setUint32(0, data.length);
    c.set(new TextEncoder().encode(type), 4);
    c.set(data, 8);
    return c;
  };
  const head = new Uint8Array(13);
  new DataView(head.buffer).setUint32(0, size);
  new DataView(head.buffer).setUint32(4, size);
  head.set([8, 2, 0, 0, 0], 8);
  const z = deflateSync(out);
  return Buffer.concat([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", head), chunk("IDAT", z.subarray(0, 100)), chunk("IDAT", z.subarray(100)), chunk("IEND", new Uint8Array())]);
}
export const encode = (h: number): [number, number, number] => {
  const v = Math.round((h + 32768) * 256);
  return [v >> 16, (v >> 8) & 255, v & 255];
};

/** The kind of TIFF the elevation server sends: little-endian, 32 bit floats in 128 px tiles, placed by tie point and pixel size. */
export function tiff(n: number, z: (i: number, row: number) => number, place: { x: number; y: number; step: number }, nodata?: string): ArrayBuffer {
  const T = 128;
  const across = Math.ceil(n / T);
  const count = across * across;
  const tags: [number, number, number, number | number[] | string][] = [
    [256, 3, 1, n], [257, 3, 1, n], [258, 3, 1, 32], [259, 3, 1, 1], [277, 3, 1, 1], [322, 3, 1, T], [323, 3, 1, T],
    [324, 4, count, []], [325, 4, count, Array(count).fill(T * T * 4)], [339, 3, 1, 3],
    [33550, 12, 3, [place.step, place.step, 0]], [33922, 12, 6, [0, 0, 0, place.x, place.y, 0]],
    ...(nodata ? [[42113, 2, nodata.length + 1, nodata + "\0"] as [number, number, number, string]] : []),
  ];
  const size = (t: number) => ({ 2: 1, 3: 2, 4: 4, 12: 8 })[t]!;
  let extra = 8 + 2 + tags.length * 12 + 4;
  const data = extra + tags.reduce((s, [, t, c]) => s + (size(t) * c > 4 ? size(t) * c + 8 : 0), 0) + 8;
  const start = Math.ceil(data / 8) * 8;
  const buf = new ArrayBuffer(start + count * T * T * 4);
  const v = new DataView(buf);
  v.setUint16(0, 0x4949); v.setUint16(2, 42, true); v.setUint32(4, 8, true); v.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, c, val], k) => {
    const p = 10 + k * 12;
    v.setUint16(p, tag, true); v.setUint16(p + 2, type, true); v.setUint32(p + 4, c, true);
    let at = p + 8;
    if (size(type) * c > 4) { v.setUint32(p + 8, extra, true); at = extra; extra += size(type) * c; }
    const list = tag === 324 ? Array.from({ length: count }, (_, i) => start + i * T * T * 4) : Array.isArray(val) ? val : [val];
    if (typeof val === "string") [...val].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
    else (list as number[]).forEach((x, i) => (type === 3 ? v.setUint16(at + 2 * i, x, true) : type === 4 ? v.setUint32(at + 4 * i, x, true) : v.setFloat64(at + 8 * i, x, true)));
  });
  for (let row = 0; row < n; row++) for (let i = 0; i < n; i++) {
    const t = Math.floor(row / T) * across + Math.floor(i / T);
    v.setFloat32(start + t * T * T * 4 + ((row % T) * T + (i % T)) * 4, z(i, row), true);
  }
  return buf;
}
