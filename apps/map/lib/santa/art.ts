// Written by scripts/santa-art/pack.py; do not edit by hand. All numbers are pixels of a frame.
export interface Sheet { src: string; w: number; h: number; cols: number; frames: number }
/** One gallop, travelling left. `anchor` is under the sleigh, `noses` is Rudolph's nose, `trail` is behind the runners. */
export const TEAM: Sheet & { fps: number; anchor: [number, number]; trail: [number, number]; noses: [number, number][] } = {
  src: "/santa-team/team.webp", w: 800, h: 432, cols: 6, frames: 24, fps: 30,
  anchor: [576, 354], trail: [758, 374],
  noses: [[27.5, 74.5], [27.6, 73.5], [28.0, 72.3], [28.4, 70.8], [29.0, 69.2], [29.7, 67.6], [30.5, 66.2], [31.2, 65.0], [31.9, 64.1], [32.6, 63.5], [33.0, 63.3], [33.2, 63.5], [33.2, 64.1], [32.9, 65.0], [32.5, 66.2], [31.8, 67.6], [31.1, 69.1], [30.3, 70.6], [29.6, 72.1], [28.9, 73.4], [28.3, 74.4], [27.9, 75.1], [27.6, 75.3], [27.4, 75.1]],
};
/** Takes the place of this part of the team frame while Santa waves. */
export const WAVE: Sheet & { x: number; y: number } = { src: "/santa-team/wave.webp", w: 304, h: 304, cols: 6, frames: 24, x: 358, y: 50 };
/** Tumbling presents, one kind per row. */
export const GIFTS: Sheet & { kinds: number } = { src: "/santa-team/gifts.webp", w: 96, h: 96, cols: 16, frames: 16, kinds: 4 };
