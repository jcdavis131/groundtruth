"""Puts rendered frames onto sheets, writes the .webp files and lib/santa/art.ts. See README.md.
python3 pack.py <team.rgba> <wave.rgba> <w> <h> <frames> <gifts.rgba> <size> <gift frames> <places.json> <map folder>"""
import json, sys
import numpy as np
from PIL import Image

team, wave, w, h, n, gifts, size, gn, places, root = sys.argv[1:]
w, h, n, size, gn = int(w), int(h), int(n), int(size), int(gn)
COLS = 6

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
xs = np.where(diff.sum(0) > 100)[0]  # Santa himself; the reins further ahead differ by a hair
ys = np.where(diff[:, xs[0]:xs[-1] + 1].any(1))[0]
x, y = max(0, xs[0] - 2) & ~1, max(0, ys[0] - 2) & ~1
ww, wh = min(w, xs[-1] + 4) - x + 1 & ~1, min(h, ys[-1] + 4) - y + 1 & ~1
sheet(a, COLS, "team.webp", 86)
sheet(b[:, y:y + wh, x:x + ww].copy(), COLS, "wave.webp", 86)
g = read(gifts, size, size)
sheet(g, gn, "gifts.webp", 88)
p = json.load(open(places))
open(f"{root}/lib/santa/art.ts", "w").write(f"""// Written by scripts/santa-art/pack.py; do not edit by hand. All numbers are pixels of a frame.
export interface Sheet {{ src: string; w: number; h: number; cols: number; frames: number }}
/** One gallop, travelling left. `anchor` is under the sleigh, `noses` is Rudolph's nose, `trail` is behind the runners. */
export const TEAM: Sheet & {{ fps: number; anchor: [number, number]; trail: [number, number]; noses: [number, number][] }} = {{
  src: "/santa-team/team.webp", w: {w}, h: {h}, cols: {COLS}, frames: {n}, fps: 30,
  anchor: [{p["anchor"][0]:.0f}, {p["anchor"][1]:.0f}], trail: [{p["trail"][0]:.0f}, {p["trail"][1]:.0f}],
  noses: {json.dumps(p["noses"])},
}};
/** Takes the place of this part of the team frame while Santa waves. */
export const WAVE: Sheet & {{ x: number; y: number }} = {{ src: "/santa-team/wave.webp", w: {ww}, h: {wh}, cols: {COLS}, frames: {n}, x: {x}, y: {y} }};
/** Tumbling presents, one kind per row. */
export const GIFTS: Sheet & {{ kinds: number }} = {{ src: "/santa-team/gifts.webp", w: {size}, h: {size}, cols: {gn}, frames: {gn}, kinds: {len(g) // gn} }};
""")
