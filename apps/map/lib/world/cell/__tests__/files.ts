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
