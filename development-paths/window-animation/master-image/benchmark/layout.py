"""Register a native candidate without art edits, or measure a run on its review canvas."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

SIZE = (570, 475)


def register(raw, destination):
    with Image.open(raw) as image:
        source = ImageOps.exif_transpose(image).convert("RGBA")
        if source.getextrema()[3] != (255, 255):
            raise ValueError("The provider returned transparency. Record a format failure before registration.")
        fitted = ImageOps.contain(source.convert("RGB"), SIZE, Image.Resampling.LANCZOS)
    offset = tuple((canvas - content) // 2 for canvas, content in zip(SIZE, fitted.size))
    out = Image.new("RGB", SIZE, "black")
    out.paste(fitted, offset)
    destination.parent.mkdir(parents=True, exist_ok=True)
    out.save(destination)


def first_sustained(mask, count=3):
    hits = np.flatnonzero(np.convolve(mask.astype(int), np.ones(count, int), mode="valid") == count)
    return int(hits[0]) if hits.size else None


def measure(path):
    with Image.open(path) as frame:
        if frame.size != SIZE:
            raise ValueError(f"Expected {SIZE} review image: {path}")
        values = np.asarray(frame.convert("RGB")).max(axis=2)
    w, h = SIZE
    # The crown band excludes the frame sides. A sustained run suppresses isolated specks.
    center = values[:h // 2, w // 8:7 * w // 8]
    top = first_sustained((center > 24).sum(axis=1) >= round(.01 * w))
    rails = []
    for strip in (values[:, 3:18], values[:, -18:-3]):
        signal = np.median(strip, axis=1) >= 14
        start = round(.70 * h)
        # Require a dark-to-light transition on the outer window edge. A bright
        # edge already present above the scan is ambiguous and must be reviewed.
        hit = first_sustained(signal[start:])
        rails.append(start + hit if hit is not None and hit > 0 and not signal[start+hit-1] else None)
    return {"crownTopY":top, "crownHeadroomPercent":round(100 * top / h, 2) if top is not None else None,
            "railYLeftRight":rails, "railPercentLeftRight":[round(100 * v / h, 2) if v is not None else None for v in rails],
            "crownInGuideBand":None if top is None else .04 <= top/h <= .08,
            "bothRailEdgesInGuideBand":None if None in rails else all(.88 <= y/h <= .92 for y in rails)}


def inspect_run(file):
    run = json.loads(file.read_text(encoding="utf-8"))
    rows = []
    for attempt in run["attempts"]:
        if attempt["state"] != "generated":
            continue
        row = {k: attempt[k] for k in ("caseId", "arm", "repeat")}
        if attempt.get("raw"):
            with Image.open(file.parent / attempt["raw"]["path"]) as native:
                row["nativeSize"] = list(native.size)
                row["nativeAspectErrorPercent"] = round(100 * abs(native.width / native.height / (6 / 5) - 1), 2)
        row.update(measure(file.parent / attempt["image"]["path"]))
        rows.append(row)
    return {"canvas":list(SIZE), "coordinateOrigin":"top-left", "status":"screening-only", "rows":rows}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    make = sub.add_parser("register")
    make.add_argument("raw", type=Path)
    make.add_argument("image", type=Path)
    check = sub.add_parser("check")
    check.add_argument("run", type=Path)
    args = parser.parse_args()
    if args.action == "register":
        register(args.raw, args.image)
    else:
        print(json.dumps(inspect_run(args.run), indent=2))
