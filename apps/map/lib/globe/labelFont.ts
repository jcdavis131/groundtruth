// The globe draws each letter of a label once and reuses the picture. A letter
// drawn before the web font arrives stays in the stand-in face for good, so one
// word can mix two faces. The first labels therefore wait for the font.

/** Longest wait, ms. After it the labels show in whatever face there is. */
export const FONT_WAIT_MS = 3000;

/** Null when `font` can be drawn now; otherwise a promise that settles, never rejects, when the wait is over. */
export function fontWait(font: string, fonts: Pick<FontFaceSet, "check" | "load" | "ready"> | undefined, capMs = FONT_WAIT_MS): Promise<void> | null {
  if (!fonts || fonts.check(font)) return null;
  // The family list holds a local stand-in too. If that one fails, `load` rejects early, so wait for `ready` as well.
  const loaded = fonts.load(font).then(
    () => undefined,
    () => fonts.ready.then(() => undefined),
  );
  return Promise.race([loaded, new Promise<void>((done) => setTimeout(done, capMs))]);
}
