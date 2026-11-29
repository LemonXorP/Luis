"""Assess opaque Apricot candidates without retouching; keep identity sign-off with reviewers."""
import argparse
import hashlib
import itertools
import json
import math
import os
import runpy
import tempfile
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

HERE = Path(__file__).resolve().parent
BENCH = HERE.parents[1]
ART = BENCH.parents[1] / "examples/apricot"
LAYOUT = runpy.run_path(str(BENCH / "layout.py"))
CHEEK = runpy.run_path(str(BENCH / "pilot/cheek-clearance.py"))
SIZE = LAYOUT["SIZE"]
PAPER, INK, SOFT = "#faf8ef", "#152e2c", "#46625c"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def collect(label, source, registered, kind):
    frame = np.asarray(Image.open(registered).convert("RGB"))
    with Image.open(source) as original:
        native = ImageOps.exif_transpose(original).convert("RGB")
        width, height = native.size
    record = {
        "id": label, "kind": kind, "rawPath": os.path.relpath(source, HERE),
        "nativeSize": [width, height], "nativeSHA256": digest(source),
        "frameSHA256": digest(registered),
    }
    if kind != "reference":
        record.update(LAYOUT["measure"](registered))
        record["nativeAspectErrorPercent"] = round(100 * abs(width / height / (6 / 5) - 1), 2)
        fitted = ImageOps.contain(native, SIZE, Image.Resampling.LANCZOS)
        offset = [(canvas - content) // 2 for canvas, content in zip(SIZE, fitted.size)]
        record["sourceRectangleXYWH"] = offset + list(fitted.size)
        # Sample relative native coordinates at the same scan density; this intermediate is never a review image.
        native_probe = registered.parent / "native-layout.png"
        native.resize(SIZE, Image.Resampling.LANCZOS).save(native_probe)
        record["nativeLayoutProbe"] = LAYOUT["measure"](native_probe)
        corners = np.asarray(upper_corners(native), dtype=np.uint8)
        record["nativeUpperCornerDarkFraction"] = round(float((corners.max(axis=2) <= 24).mean()), 4)
    eyes, cheeks = {}, {}
    for side, bounds in CHEEK["SIDES"].items():
        try:
            mask, _ = CHEEK["iris"](frame, bounds)
            y, x = np.nonzero(mask)
            if min(x) <= bounds[0] + 1 or max(x) >= bounds[1] - 1 or min(y) <= 206 or max(y) >= 334:
                raise ValueError("selected component meets the edge of the calibrated search window")
            eyes[side] = {
                "center": [round(float(x.mean()), 2), round(float(y.mean()), 2)],
                "width": int(x.max() - x.min() + 1), "height": int(y.max() - y.min() + 1),
            }
            cheeks[side] = CHEEK["measure"](frame, side)
        except (ValueError, StopIteration, IndexError) as error:
            cheeks[side] = {"status": "unresolved", "reason": str(error) or "skin boundary unresolved"}
    record["irisComponents"], record["cheekSections"] = eyes, cheeks
    if set(eyes) == {"left", "right"}:
        left, right = eyes["left"], eyes["right"]
        span = math.dist(left["center"], right["center"])
        record["interIrisPx"] = round(span, 2)
        record["meanIrisWidthOverSpan"] = round((left["width"] + right["width"]) / (2 * span), 3)
    return record


def upper_corners(image):
    """Join the upper-left and upper-right 8% patches to check dark backdrop applicability."""
    w, h = image.size
    dx, dy = max(1, round(w * .08)), max(1, round(h * .08))
    corners = Image.new("RGB", (2 * dx, dy))
    corners.paste(image.crop((0, 0, dx, dy)), (0, 0))
    corners.paste(image.crop((w - dx, 0, w, dy)), (dx, 0))
    return corners


def supplemental_sections(image):
    """Locate color components without an absolute area cutoff; retain close-ups for operator review."""
    hsv = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2HSV)
    hue, sat, value = hsv.transpose(2, 0, 1)
    green = (hue >= 24) & (hue <= 86) & (sat >= 42) & (value >= 47)
    eyes, cheeks = {}, {}
    for side, (x0, x1) in CHEEK["SIDES"].items():
        window = np.zeros_like(green)
        window[206:335, x0 + 1:x1] = green[206:335, x0 + 1:x1]
        count, labels, stats, centers = cv2.connectedComponentsWithStats(window.astype("uint8"), connectivity=8)
        if count < 2:
            continue
        component = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
        x, y, w, h, area = stats[component]
        if x == x0 + 1 or x + w == x1 or y == 206 or y + h == 335:
            continue
        eyes[side] = {"center": [round(float(v), 2) for v in centers[component]],
                      "width": int(w), "height": int(h), "area": int(area)}
        mask = labels == component
        cx = int(np.floor(centers[component, 0] + .5))
        try:
            first, last = CHEEK["section"](np.asarray(image), mask, cx, CHEEK["SKIN_LEVELS"][1])
            cheeks[side] = {"x": cx, "firstSkinY": first, "lastSkinY": last, "skinHeightPx": last-first+1}
        except (ValueError, StopIteration, IndexError):
            cheeks[side] = {"status": "unresolved"}
    data = {"irisComponents": eyes, "cheekSections": cheeks}
    if set(eyes) == {"left", "right"}:
        span = math.dist(eyes["left"]["center"], eyes["right"]["center"])
        data["interIrisPx"] = round(span, 2)
        data["meanIrisWidthOverSpan"] = round((eyes["left"]["width"] + eyes["right"]["width"]) / (2*span), 3)
    return data


def scaled_eye_crop(image, record):
    """Center each pair of eye centroids in the same left-right spread, keeping roll unchanged."""
    eyes = record["irisComponents"]
    if "interIrisPx" not in record:
        return None
    lx, ly = eyes["left"]["center"]
    rx, ry = eyes["right"]["center"]
    cx, cy, span = (lx + rx) / 2, (ly + ry) / 2, record["interIrisPx"]
    scale = span / 119
    return image.transform(
        (305, 213), Image.Transform.AFFINE,
        (scale, 0, cx - 152 * scale, 0, scale, cy - 121 * scale), Image.Resampling.BICUBIC,
    )


def freckle_candidates(crop, red_delta=60, min_area=9):
    """Count red-brown islands near reference cheek coordinates after eye alignment."""
    rgb = np.asarray(crop).astype("int16")
    r, g, b = rgb.transpose(2, 0, 1)
    red = (r >= 105) & (r <= 230) & (g <= 145) & (b <= 122) & (r - g >= red_delta) & (g >= b)
    output = {}
    for side, (x0, x1) in {"left": (52, 108), "right": (197, 253)}.items():
        y0, y1 = 143, 180
        grid = red[y0:y1, x0:x1]
        n, _, stats, centers = cv2.connectedComponentsWithStats(grid.astype("uint8"), connectivity=8)
        spots = []
        for index in range(1, n):
            x, y, w, h, area = stats[index]
            if x == 0 or y == 0 or x + w == x1 - x0 or y + h == y1 - y0:
                continue
            if not (min_area <= area <= 55 and .4 < w / h < 2.2):
                continue
            cx, cy = centers[index]
            if not red[y0 + round(cy), x0 + round(cx)]:
                continue
            spots.append({"center": [round(float(x0 + cx), 1), round(float(y0 + cy), 1)], "area": int(area)})
        output[side] = spots
    return output


def spot_distances(reference, sample):
    refs = [p["center"] for p in reference]
    points = [p["center"] for p in sample]
    if len(refs) != 3 or len(points) != 3:
        return None
    assignments = ([math.dist(a, b) for a, b in zip(refs, order)] for order in itertools.permutations(points))
    return [round(v, 2) for v in min(assignments, key=sum)]


def font(size):
    try:
        return ImageFont.truetype("DejaVuSans.ttf", size)
    except OSError:
        return ImageFont.load_default(size=size)


def sheet(items):
    gutter, row = 16, 219
    out = Image.new("RGB", (1088, 74 + row * len(items)), PAPER)
    d = ImageDraw.Draw(out)
    d.text((gutter, 5), "Apricot   /   reference to window master", fill=INK, font=font(23))
    for x, label in [(16,"114 x 95"), (152,"Full registered frame"), (408,"Eye-aligned detail"), (728,"Lower frame / hand contact")]:
        d.text((x, 45), label, fill=SOFT, font=font(16))
    for i, (data, im) in enumerate(items):
        y = 73 + row * i
        d.line((16, y - 2, 1072, y - 2), fill="#c7cbbe")
        d.text((16, y + 6), data["id"], fill=INK, font=font(17))
        out.paste(im.resize((114, 95), Image.Resampling.LANCZOS), (16, y + 40))
        out.paste(im.resize((246, 205), Image.Resampling.LANCZOS), (151, y + 4))
        crop = scaled_eye_crop(im, data["supplementalScaleProbe"])
        if crop:
            out.paste(crop, (408, y + 1))
        else:
            d.text((412, y + 74), "Iris alignment unresolved", fill=SOFT, font=font(16))
        if data["kind"] == "reference":
            d.text((732, y + 70), "Hands outside source portrait", fill=SOFT, font=font(16))
            continue
        band = im.crop((0, 316, 570, 475)).resize((350, 98), Image.Resampling.LANCZOS)
        out.paste(band, (728, y + 8))
        top, rails = data["crownHeadroomPercent"], data["railPercentLeftRight"]
        d.text((730, y + 119), f"Top {top}%     Rail {rails[0]} / {rails[1]}%", fill=INK, font=font(15))
        for i, side in enumerate(("left", "right")):
            h = data["supplementalScaleProbe"]["cheekSections"].get(side, {}).get("skinHeightPx")
            d.text((730, y + 148 + 22 * i), f"{side.title()} cheek (scale probe): {h} px" if h is not None else
                   f"{side.title()} cheek section: unresolved", fill=SOFT, font=font(15))
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidates", nargs="+", metavar="ID=FILE")
    parser.add_argument("--rework", action="append", default=[], metavar="ID=FILE")
    parser.add_argument("--out", type=Path, default=HERE)
    args = parser.parse_args()
    inputs = [("Reference", ART / "reference.png", "reference"),
              ("Pilot B1", BENCH / "pilot/native/b1.png", "historical control")]
    for kind, tokens in [("new candidate", args.candidates), ("framing rework", args.rework)]:
        for token in tokens:
            label, sep, filename = token.partition("=")
            if not sep or not label or not filename or label in [entry[0] for entry in inputs]:
                parser.error("Supply one unique ID=FILE per new original or rework")
            inputs.append((label, Path(filename).resolve(), kind))
    items = []
    with tempfile.TemporaryDirectory() as temp:
        framed = Path(temp) / "frame.png"
        for label, source, kind in inputs:
            LAYOUT["register"](source, framed)
            record = collect(label, source, framed, kind)
            with Image.open(framed) as im:
                image = im.convert("RGB")
            scale_probe = supplemental_sections(image)
            record["supplementalScaleProbe"] = scale_probe
            aligned = scaled_eye_crop(image, scale_probe)
            if aligned is not None:
                scale_probe["alignedSpotCandidates"] = freckle_candidates(aligned)
                counts = [freckle_candidates(aligned, delta, area) for delta in [55, 60, 65] for area in [9, 10, 11]]
                scale_probe["spotCountSensitivity"] = {
                    side: sorted({len(run[side]) for run in counts}) for side in ("left", "right")
                }
                if items:
                    reference_spots = items[0][0]["supplementalScaleProbe"]["alignedSpotCandidates"]
                    scale_probe["rightSpotDistancesFromReference"] = spot_distances(reference_spots["right"],
                                                                                  scale_probe["alignedSpotCandidates"]["right"])
            items.append((record, image))
    result = {
        "schema": "window-master/community-measurements-v1", "size": list(SIZE),
        "scope": "registered composition, color-defined iris and vertical cheek sections for Apricot",
        "reference": items[0][0], "historicalControl": items[1][0],
        "candidates": [row for row, _ in items if row["kind"] == "new candidate"],
        "reworks": [row for row, _ in items if row["kind"] == "framing rework"],
    }
    args.out.mkdir(exist_ok=True, parents=True)
    (args.out / "metrics.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    sheet(items).save(args.out / "contact-sheet.png", optimize=True)


if __name__ == "__main__":
    main()
