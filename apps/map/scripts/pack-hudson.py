#!/usr/bin/env python3
"""Pack the static Hudson degree-3 3DGS PLY into a headerless .splat and camera JSON.

Python 3.10+, NumPy. Usage: python pack-hudson.py r2.ply cameras.json output/
XYZ and camera matrices stay in the same COLMAP world frame. The baked color
approximates appearance along the source trajectory. Frustum membership tests
Gaussian centers only, without estimating occlusion. No test pose selects color.
"""
import argparse
import json
from pathlib import Path

import numpy as np

ROW = np.dtype([("xyz", "<f4", 3), ("scale", "<f4", 3),
                ("rgba", "u1", 4), ("wxyz", "u1", 4)])
C0 = 0.28209479177387814


def parse_ply(path):
    names = ["x", "y", "z", "nx", "ny", "nz"]
    for prefix, size in (("f_dc", 3), ("f_rest", 45), ("opacity", 1),
                         ("scale", 3), ("rot", 4)):
        names.extend(prefix if size == 1 else f"{prefix}_{i}" for i in range(size))
    dtype = np.dtype([(name, "<f4") for name in names])
    with path.open("rb") as stream:
        if stream.readline(16).strip() != b"ply" or stream.readline(64).strip() != b"format binary_little_endian 1.0":
            raise ValueError("expected little-endian binary PLY 1.0")
        fields, count = [], None
        while True:
            line = stream.readline(4096).decode("ascii").strip()
            if line.startswith("comment "):
                continue
            if line == "end_header":
                break
            if line.startswith("element vertex ") and count is None:
                count = int(line.split()[2])
            elif line.startswith("property float ") and count is not None:
                fields.append(line.split()[2])
            else:
                raise ValueError("unexpected PLY structure")
        if fields != names or not count or count < 1:
            raise ValueError("expected one nonempty 62-float degree-3 vertex table")
        if path.stat().st_size != stream.tell() + count * dtype.itemsize:
            raise ValueError("invalid PLY payload size")
        points = np.fromfile(stream, dtype="<f4", count=count * len(names)).reshape(count, -1)
    if not np.isfinite(points).all():
        raise ValueError("non-finite vertices")
    return points


def cameras(path, count):
    src = json.loads(path.read_text(encoding="utf-8"))
    train, test = src["train"], src["heldout"]
    ids = sorted(train + test)
    if (not train or any(type(i) is not int for i in ids) or len(set(ids)) != len(ids)
            or set(ids).intersection(src.get("excluded_originals", []))):
        raise ValueError("empty, overlapping or invalid camera split")
    width, height = src["resolution"]
    k = np.asarray(src["K"], dtype=float)
    if (k.shape != (3, 3) or not np.isfinite(k).all()
            or not np.allclose(k[2], [0, 0, 1]) or k[0, 1] or k[1, 0]
            or min(width, height, k[0, 0], k[1, 1]) <= 0):
        raise ValueError("expected undistorted pinhole calibration")
    poses, refs = [], []
    for i in ids:
        m = np.asarray(src["world_to_camera"][str(i)], dtype=float)
        if (m.shape != (4, 4) or not np.isfinite(m).all()
                or not np.allclose(m[3], [0, 0, 0, 1])
                or not np.allclose(m[:3, :3] @ m[:3, :3].T, np.eye(3), atol=1e-5)
                or abs(np.linalg.det(m[:3, :3]) - 1) > 1e-5):
            raise ValueError(f"invalid pose {i}")
        poses.append(dict(id=i, w2c=m.ravel().tolist()))
        if i in train:
            refs.append(m)
    meta = dict(count=count, width=width, height=height, fx=k[0, 0], fy=k[1, 1],
                cx=k[0, 2], cy=k[1, 2], poses=poses)
    return meta, np.stack(refs)


def directions(xyz, meta, refs):
    # R X + t is world-to-camera. Camera center C = -R^T t.
    centers = -np.einsum("kji,kj->ki", refs[:, :3, :3], refs[:, :3, 3])
    best = np.full(len(xyz), np.inf)
    index = np.zeros(len(xyz), dtype=int)
    for i, m in enumerate(refs):
        x, y, z = np.einsum("ij,nj->in", m[:3, :3], xyz) + m[:3, 3, None]
        u = meta["fx"] * x + meta["cx"] * z
        v = meta["fy"] * y + meta["cy"] * z
        visible = ((z > 0) & (u >= 0) & (u < meta["width"] * z)
                   & (v >= 0) & (v < meta["height"] * z))
        distance = x*x + y*y + z*z
        closer = visible & (distance < best)
        best[closer] = distance[closer]
        index[closer] = i
    seen = np.isfinite(best)
    delta = xyz - centers[index]
    delta[~seen] = 0
    delta[seen] /= np.linalg.norm(delta[seen], axis=1, keepdims=True)
    # Unseen means only the degree-zero coefficient contributes.
    return delta, seen


def harmonics(direction):
    # Standard real SH in 3DGS order (l = 1,2,3 and m from -l to +l).
    x, y, z = direction.T
    a, b, c = x*x, y*y, z*z
    return np.column_stack((
        -0.4886025119029199*y, 0.4886025119029199*z, -0.4886025119029199*x,
        1.0925484305920792*x*y, -1.0925484305920792*y*z,
        0.31539156525252005*(2*c-a-b), -1.0925484305920792*x*z,
        0.5462742152960396*(a-b),
        -0.5900435899266435*y*(3*a-b), 2.890611442640554*x*y*z,
        -0.4570457994644658*y*(4*c-a-b), 0.3731763325901154*z*(2*c-3*a-3*b),
        -0.4570457994644658*x*(4*c-a-b), 1.445305721320277*z*(a-b),
        -0.5900435899266435*x*(a-3*b),
    ))


def pack(points, meta, refs):
    n = len(points)
    out = np.empty(n, dtype=ROW)
    out["xyz"] = points[:, :3]
    out["scale"] = np.exp(points[:, 55:58].astype(float))
    if not np.all(np.isfinite(out["scale"]) & (out["scale"] > 0)):
        raise ValueError("invalid linear scale")
    q = points[:, 58:62].astype(float)
    norm = np.linalg.norm(q, axis=1, keepdims=True)
    if (norm == 0).any():
        raise ValueError("zero rotation quaternion")
    out["wxyz"] = np.rint(128 + 127*q/norm)
    opacity = np.exp(-np.logaddexp(0, -points[:, 54].astype(float)))
    out["rgba"][:, 3] = np.rint(255 * opacity)
    direction, seen = directions(out["xyz"].astype(float), meta, refs)
    dc = 0.5 + C0 * points[:, 6:9].astype(float)
    # PLY stores the 15 higher-order coefficients for R, then G, then B.
    rgb = dc + np.einsum("nck,nk->nc", points[:, 9:54].reshape(n, 3, 15),
                         harmonics(direction))
    out["rgba"][:, :3] = np.rint(255 * rgb.clip(0, 1))
    diff = np.abs(out["rgba"][:, :3] - np.rint(255 * dc.clip(0, 1)))
    stats = dict(points=n, in_training_frustum=int(seen.sum()), bytes=out.nbytes,
                 changed_vs_dc=int((diff > 0).any(axis=1).sum()),
                 mean_abs_channel_change=float(diff.mean()),
                 p95_abs_channel_change=float(np.percentile(diff, 95)))
    return out, stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ply", type=Path)
    parser.add_argument("cameras", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    points = parse_ply(args.ply)
    meta, refs = cameras(args.cameras, len(points))
    packed, stats = pack(points, meta, refs)
    args.output.mkdir(parents=True, exist_ok=True)
    packed.tofile(args.output / "street.splat")
    (args.output / "street.json").write_text(
        json.dumps(meta, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps(stats, sort_keys=True))


if __name__ == "__main__":
    main()
