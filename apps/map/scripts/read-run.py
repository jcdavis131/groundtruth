#!/usr/bin/env python3
"""Validate an arxiviq.run.v1 GeoJSON export and print a summary or CSV."""

import argparse
import csv
import json
import math
import sys
from pathlib import Path


def require(ok, message):
    if not ok:
        raise ValueError(message)


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def read_run(doc):
    require(isinstance(doc, dict) and doc.get("type") == "FeatureCollection"
            and doc.get("schema") == "arxiviq.run.v1" and doc.get("tickHz") == 60,
            "expected an arxiviq.run.v1 FeatureCollection at 60 Hz")
    features = doc.get("features")
    require(isinstance(features, list) and features, "no driver segments")
    for i, feature in enumerate(features):
        label = f"segment {i}"
        require(isinstance(feature, dict) and feature.get("type") == "Feature",
                f"{label}: expected Feature")
        props, geom = feature.get("properties"), feature.get("geometry")
        require(isinstance(props, dict) and isinstance(geom, dict)
                and isinstance(props.get("pilot"), str) and props["pilot"].strip() and props["pilot"].lstrip()[0].isalpha()
                and props.get("vehicle") in ("car", "boat"), f"{label}: invalid metadata")
        points = geom.get("coordinates")
        if geom.get("type") == "Point":
            points = [points]
        else:
            require(geom.get("type") == "LineString" and isinstance(points, list)
                    and len(points) >= 2, f"{label}: expected Point or LineString")
        for key in ("ticks", "speedMps", "headingDeg", "events"):
            require(isinstance(props.get(key), list) and len(props[key]) == len(points),
                    f"{label}: {key} must have {len(points)} entries")
        previous = 0
        for j, point in enumerate(points):
            tick = props["ticks"][j]
            require(isinstance(point, list) and len(point) in (2, 3)
                    and all(map(number, point)) and abs(point[0]) <= 180 and abs(point[1]) <= 90
                    and type(tick) is int and tick >= previous
                    and number(props["speedMps"][j]) and number(props["headingDeg"][j])
                    and props["events"][j] in ("", "start", "finish", "impact"), f"{label}: invalid sample {j}")
            previous = tick
        yield props, points


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--csv", action="store_true", help="write CSV to stdout, summary to stderr")
    args = parser.parse_args()
    try:
        segments = list(read_run(json.loads(args.file.read_text(encoding="utf-8"))))
    except (OSError, ValueError, OverflowError, RecursionError) as exc:
        parser.error(str(exc))

    if args.csv:
        writer = csv.writer(sys.stdout, lineterminator="\n")
        writer.writerow(("segment", "pilot", "vehicle", "tick", "seconds", "lon", "lat",
                         "altitudeM", "speedMps", "headingDeg", "event"))
    for i, (props, points) in enumerate(segments):
        ticks, speeds = props["ticks"], props["speedMps"]
        print(f"{i} {props['pilot']} ({props['vehicle']})  {len(points)} samples  "
              f"{(ticks[-1] - ticks[0]) / 60:.2f} s  peak {max(map(abs, speeds)):.2f} m/s  "
              f"{props['events'].count('impact')} impact markers",
              file=sys.stderr if args.csv else sys.stdout)
        if args.csv:
            for j, point in enumerate(points):
                writer.writerow((i, props["pilot"], props["vehicle"], ticks[j], ticks[j] / 60,
                                 *point[:2], point[2] if len(point) == 3 else "", speeds[j],
                                 props["headingDeg"][j], props["events"][j]))


if __name__ == "__main__":
    main()
