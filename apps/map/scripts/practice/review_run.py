"""Check a local arXivIQ practice export and optionally write a Shaft motion CSV."""

import argparse
import csv
import json
import math
from pathlib import Path

HZ = 60
MAX_BYTES = 8 * 1024 * 1024
MAX_SAMPLES = 15 * 60 * HZ + 1  # 15 minutes plus initial rest
CAPS = {"car": 40, "boat": 35}
SOURCES = ("midtown", "atlas", "import", "harbor")
# Two positions rounded to five decimals plus a velocity rounded to four.
DELTA_EPS = HZ * 1e-5 + 0.5e-4 + 1e-8
SPEED_EPS = math.sqrt(2) * 0.5e-4 + 1e-8


def unique_fields(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("duplicate JSON field")
        obj[key] = value
    return obj


def finite_float(token):
    number = float(token)
    if not math.isfinite(number):
        raise ValueError("non-finite JSON number")
    return number


def read_run(stream):
    data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("input exceeds 8 MiB")
    run = json.loads(data.decode("utf-8-sig"), parse_constant=finite_float,
                     parse_float=finite_float, object_pairs_hook=unique_fields)
    if not isinstance(run, dict) or run.get("schema") != "arxiviq.practice/1":
        raise ValueError("expected an arxiviq.practice/1 object")
    if run.get("hz") != HZ or type(run.get("complete")) is not bool:
        raise ValueError("expected 60 Hz and a boolean complete flag")
    vehicle = run.get("vehicle")
    if not isinstance(vehicle, str) or vehicle not in CAPS or run.get("source") not in SOURCES:
        raise ValueError("unsupported vehicle or course source")
    rows = run.get("samples")
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_SAMPLES:
        raise ValueError(f"expected 1 to {MAX_SAMPLES} samples")

    distance = peak = 0.0
    for frame, row in enumerate(rows):
        if not isinstance(row, list) or len(row) != 4:
            raise ValueError(f"frame {frame} needs [x, z, vx, vz]")
        for value, places in zip(row, (5, 5, 4, 4)):
            if (type(value) not in (float, int) or abs(value) > 1e8
                    or round(value, places) != value):
                raise ValueError(f"frame {frame} has an invalid value or precision")
        x, z, vx, vz = row
        speed = math.hypot(vx, vz)
        if speed > CAPS[vehicle] + SPEED_EPS:
            raise ValueError(f"frame {frame} exceeds the {vehicle} speed cap")
        if frame == 0:
            if speed:
                raise ValueError("frame 0 must start at rest")
        else:
            dx, dz = x - rows[frame - 1][0], z - rows[frame - 1][1]
            if max(abs(dx * HZ - vx), abs(dz * HZ - vz)) > DELTA_EPS:
                raise ValueError(f"frame {frame} velocity disagrees with displacement")
            distance += math.hypot(dx, dz)
        peak = max(peak, speed)
    if run["complete"] and not distance:
        raise ValueError("a completed run needs movement")
    return run, distance, peak


def main():
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="Example: python3 review_run.py run.json --csv motion.csv. "
               "Samples use local metres east and south and velocities in m/s. "
               "The 8 MiB input limit allows 15 minutes of ticks at 60 Hz. "
               "Only the motion and required metadata are checked.")
    parser.add_argument("run", type=Path, help="practice JSON file")
    parser.add_argument("--csv", type=Path, help="new file with frame,x,z,vx,vz (never overwrite)")
    args = parser.parse_args()
    try:
        with args.run.open("rb") as stream:
            run, distance, peak = read_run(stream)
        rows = run["samples"]
        if args.csv:
            with args.csv.open("x", encoding="utf-8", newline="") as out:
                writer = csv.writer(out, lineterminator="\n")
                writer.writerow(("frame", "x", "z", "vx", "vz"))
                for i, (x, z, vx, vz) in enumerate(rows):
                    writer.writerow((i, f"{x:.5f}", f"{z:.5f}", f"{vx:.4f}", f"{vz:.4f}"))
    except (ValueError, OSError, RecursionError, OverflowError) as exc:
        parser.error(str(exc))

    seconds = (len(rows) - 1) / HZ
    status = "complete" if run["complete"] else "partial"
    print(f"Valid motion · {run['vehicle']} · {run['source']} · marked {status}")
    print(f"{len(rows)} samples at 60 Hz · {seconds:.3f} s · {distance:.2f} m sampled distance")
    print(f"Mean speed {distance / seconds if seconds else 0:.2f} m/s · peak {peak:.2f} m/s")
    print("This checks simulated motion only. It does not verify score, route legality, "
          "native gameplay, asset streaming, GPU performance or frame rate.")


if __name__ == "__main__":
    main()
