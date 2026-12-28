// WCAG contrast over the Drafting Board tokens (cheat-sheet §13, Prompt 2).
//
// The tokens already live in app/globals.css; this is only the checker, run
// as a test over the CSS variables (contrast.test.ts) so a token edit that
// drops a text pair under WCAG AA fails in CI instead of being eyeballed.
// Night-board surfaces are translucent (e.g. --card is rgba over the night
// background), so colours are composited over the theme background before
// the ratio is computed — that is the colour a reader actually sees.

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Parse #rgb, #rrggbb, rgb() and rgba(). Null for anything else. */
export function parseColor(text: string): Rgba | null {
  const t = text.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(t);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split("").map((c) => c + c).join("") : hex[1];
    const n = parseInt(h, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const fn = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\s*\)$/i.exec(t);
  if (fn) {
    const a = fn[4] === undefined ? 1 : fn[4].endsWith("%") ? parseFloat(fn[4]) / 100 : parseFloat(fn[4]);
    return { r: +fn[1], g: +fn[2], b: +fn[3], a };
  }
  return null;
}

/** Composite a possibly translucent colour over an opaque backdrop. */
export function compositeOver(fg: Rgba, backdrop: Rgba): Rgba {
  const mix = (f: number, b: number) => f * fg.a + b * (1 - fg.a);
  return { r: mix(fg.r, backdrop.r), g: mix(fg.g, backdrop.g), b: mix(fg.b, backdrop.b), a: 1 };
}

function luminance(c: Rgba): number {
  const lin = (v: number) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** WCAG contrast ratio between two colours, compositing alpha over `backdrop`. */
export function contrastRatio(fgText: string, bgText: string, backdropText = "#ffffff"): number {
  const backdrop = parseColor(backdropText);
  const fg0 = parseColor(fgText);
  const bg0 = parseColor(bgText);
  if (!backdrop || !fg0 || !bg0) throw new Error(`unparseable colour: ${fgText} on ${bgText}`);
  const bg = compositeOver(bg0, backdrop);
  const fg = compositeOver(fg0, bg);
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export interface ContrastPair {
  name: string;
  fg: string;
  bg: string;
  /** Minimum ratio; WCAG AA normal text is 4.5. */
  min?: number;
}

export interface ContrastResult extends ContrastPair {
  ratio: number;
  min: number;
  pass: boolean;
}

export function checkContrast(pairs: ContrastPair[], backdrop = "#ffffff"): ContrastResult[] {
  return pairs.map((p) => {
    const ratio = contrastRatio(p.fg, p.bg, backdrop);
    const min = p.min ?? 4.5;
    return { ...p, ratio: +ratio.toFixed(2), min, pass: ratio >= min };
  });
}

/**
 * Read CSS custom properties from every top-level block matching `selector`
 * (later blocks win, as in the cascade for equal specificity). Values are
 * returned raw; use resolveVar to follow var() chains.
 */
export function cssVars(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, "g");
  let m: RegExpExecArray | null;
  while ((m = block.exec(css))) {
    for (const d of m[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[d[1]] = d[2].trim();
  }
  return out;
}

/** Follow var(--x) chains until a literal value; null if unknown or cyclic. */
export function resolveVar(vars: Record<string, string>, name: string): string | null {
  const seen = new Set<string>();
  let value = vars[name];
  while (value !== undefined) {
    const m = /^var\((--[\w-]+)\)$/.exec(value.trim());
    if (!m) return value.trim();
    if (seen.has(m[1])) return null;
    seen.add(m[1]);
    value = vars[m[1]];
  }
  return null;
}
