// Consistent screenshot grade (cheat-sheet §13, Prompt 3): one
// lift/gamma/gain + saturation LUT applied identically to every capture so
// before/after and place-to-place shots stay comparable. Grade reveals,
// never manufactures: defaults are identity, output is clamped, and the
// params travel with the image (claims ledger) via buildLut's return.
//
// Deferred wiring: apply where insight/OG PNGs are rendered
// (lib/insights/render/) and stamp params into image metadata — that lane
// was not touched in this pass (see README.md in this folder).

export interface GradeParams {
  lift: number;
  gamma: number;
  gain: number;
  saturation: number;
}

export const GRADE_DEFAULT: GradeParams = { lift: 0, gamma: 1, gain: 1, saturation: 1 };

export type Rgb = [number, number, number];

export function gradePixel(rgb: Rgb, params: Partial<GradeParams> = GRADE_DEFAULT): Rgb {
  const q: GradeParams = { ...GRADE_DEFAULT, ...params };
  let v = rgb.map((x) => {
    x = x / 255;
    x = q.lift + (1 - q.lift) * x;
    x = Math.pow(Math.max(x, 0), 1 / q.gamma) * q.gain;
    return x;
  });
  const luma = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  v = v.map((x) => luma + (x - luma) * q.saturation);
  return v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255)) as Rgb;
}

export interface Lut {
  size: number;
  title: string;
  params: GradeParams;
  /** size^3 entries in .cube order (red fastest), each channel 0..1. */
  entries: Rgb[];
}

export function buildLut(size = 4, params: Partial<GradeParams> = GRADE_DEFAULT): Lut {
  const out: Rgb[] = [];
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const c = [r, g, b].map((i) => Math.round((i / (size - 1)) * 255)) as Rgb;
        out.push(gradePixel(c, params).map((x) => +(x / 255).toFixed(6)) as Rgb);
      }
  return { size, title: "groundtruth-drafting-board", params: { ...GRADE_DEFAULT, ...params }, entries: out };
}
