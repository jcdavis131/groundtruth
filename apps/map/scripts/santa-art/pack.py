"""Puts rendered frames onto sheets, writes the .webp files and lib/santa/art.ts. See README.md.
python3 pack.py <team.rgba> <wave.rgba> <w> <h> <frames> <gifts.rgba> <size> <gift frames> <places.json> <map folder>"""
import json, sys
import numpy as np
from PIL import Image

team, wave, w, h, n, gifts, size, gn, places, root = sys.argv[1:]
w, h, n, size, gn = int(w), int(h), int(n), int(size), int(gn)
COLS = 4  # sheets stay under 4,096 pixels wide
LOOP = 12  # poses in a second, as in stop motion

def read(path, w, h):
    return np.frombuffer(open(path, "rb").read(), np.uint8).reshape(-1, h, w, 4).copy()

def bleed(f):
    """Give clear pixels the colour of their neighbours, so that the edges keep no dark rim after compression."""
    c, k = f[..., :3].astype(np.float32), (f[..., 3] > 0).astype(np.float32)
    for _ in range(10):
        s, m = np.zeros_like(c), np.zeros_like(k)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            m += np.roll(k, (dy, dx), (0, 1)); s += np.roll(c * k[..., None], (dy, dx), (0, 1))
        new = (k == 0) & (m > 0)
        c[new] = s[new] / m[new][:, None]; k[new] = 1
    f[..., :3] = c.clip(0, 255).astype(np.uint8)
    return f

def sheet(frames, cols, out, quality):
    h, w = frames.shape[1:3]; rows = -(-len(frames) // cols)
    big = np.zeros((rows * h, cols * w, 4), np.uint8)
    for i, f in enumerate(frames):
        big[i // cols * h:(i // cols + 1) * h, i % cols * w:(i % cols + 1) * w] = bleed(f)
    Image.fromarray(big).save(f"{root}/public/santa-team/{out}", quality=quality, alpha_quality=90, method=6, exact=True)

a, b = read(team, w, h), read(wave, w, h)
diff = (np.abs(a.astype(int) - b).max(3) > 6).sum(0)
left = np.where(diff.sum(0) > 100)[0][0]  # Santa himself; the reins further ahead differ by a hair
right = np.where(diff.any(0))[0][-1]  # up to the last bit of his hat
ys = np.where(diff[:, left:right + 1].any(1))[0]
x, y = max(0, left - 2) & ~1, max(0, ys[0] - 2) & ~1
ww, wh = min(w, right + 4) - x + 1 & ~1, min(h, ys[-1] + 4) - y + 1 & ~1
sheet(a, COLS, "clay-team.webp", 90)
sheet(b[:, y:y + wh, x:x + ww].copy(), COLS, "clay-wave.webp", 90)
g = read(gifts, size, size)
sheet(g, gn, "clay-gifts.webp", 88)
p = json.load(open(places))
open(f"{root}/lib/santa/art.ts", "w").write(f"""// Written by scripts/santa-art/pack.py; do not edit by hand. All numbers are pixels of a frame.
export interface Sheet {{ src: string; w: number; h: number; cols: number; frames: number }}
/** One gallop, travelling left. `anchor` is under the sleigh, `trail` is behind the runners; `noses` (Rudolph's) and `lamps` (the near lantern) go by frame. */
export const TEAM: Sheet & {{ fps: number; anchor: [number, number]; trail: [number, number]; noses: [number, number][]; lamps: [number, number][] }} = {{
  src: "/santa-team/clay-team.webp", w: {w}, h: {h}, cols: {COLS}, frames: {n}, fps: {LOOP},
  anchor: [{p["anchor"][0]:.0f}, {p["anchor"][1]:.0f}], trail: [{p["trail"][0]:.0f}, {p["trail"][1]:.0f}],
  noses: {json.dumps(p["noses"])},
  lamps: {json.dumps(p["lamps"])},
}};
/** Takes the place of this part of the team frame while Santa waves. */
export const WAVE: Sheet & {{ x: number; y: number }} = {{ src: "/santa-team/clay-wave.webp", w: {ww}, h: {wh}, cols: {COLS}, frames: {n}, x: {x}, y: {y} }};
/** Tumbling presents, one kind per row. */
export const GIFTS: Sheet & {{ kinds: number }} = {{ src: "/santa-team/clay-gifts.webp", w: {size}, h: {size}, cols: {gn}, frames: {gn}, kinds: {len(g) // gn} }};
""")
