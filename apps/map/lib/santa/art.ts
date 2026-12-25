// Written by scripts/santa-art/pack.py; do not edit by hand. All numbers are pixels of a frame.
export interface Sheet { src: string; w: number; h: number; cols: number; frames: number }
/** One gallop, travelling left. `anchor` is under the sleigh, `trail` is behind the runners; `noses` (Rudolph's) and `lamps` (the near lantern) go by frame. */
export const TEAM: Sheet & { fps: number; anchor: [number, number]; trail: [number, number]; noses: [number, number][]; lamps: [number, number][] } = {
  src: "/santa-team/clay-team.webp", w: 1000, h: 580, cols: 4, frames: 12, fps: 12,
  anchor: [720, 482], trail: [948, 508],
  noses: [[25.5, 128.9], [26.7, 126.1], [29.0, 121.7], [32.0, 117.0], [35.1, 113.2], [37.1, 111.2], [37.4, 111.4], [35.7, 113.7], [32.7, 117.7], [29.5, 122.5], [26.9, 126.7], [25.6, 129.1]],
  lamps: [[560.1, 179.9], [560.8, 175.7], [562.9, 170.9], [565.7, 166.9], [568.5, 164.7], [570.6, 165.0], [571.4, 167.7], [570.5, 171.8], [568.3, 176.5], [565.4, 180.4], [562.6, 182.5], [560.7, 182.4]],
};
/** Takes the place of this part of the team frame while Santa waves. */
export const WAVE: Sheet & { x: number; y: number } = { src: "/santa-team/clay-wave.webp", w: 394, h: 448, cols: 4, frames: 12, x: 468, y: 50 };
/** Tumbling presents, one kind per row. */
export const GIFTS: Sheet & { kinds: number } = { src: "/santa-team/clay-gifts.webp", w: 96, h: 96, cols: 16, frames: 16, kinds: 4 };
