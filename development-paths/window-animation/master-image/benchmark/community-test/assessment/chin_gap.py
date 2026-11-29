"""Reproject the operator's sample points onto immutable 570x475 frames and measure clearance."""
import hashlib
import json
import math
import runpy
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

from assess import BENCH, HERE, INK, PAPER, SOFT, font

LAYOUT = runpy.run_path(str(BENCH / "layout.py"))


def main():
    points = json.loads((HERE / "chin-picks.json").read_text())
    output = Image.new("RGB", (1040, 70 + math.ceil(len(points) / 2) * 192), PAPER)
    pen = ImageDraw.Draw(output)
    pen.text((16, 8), "Chin to sill   /   matched scale, 570 x 475 design pixels", font=font(24), fill=INK)
    pen.text((16, 42), "Pink: centre of chin contour.   Teal: sill height from the two outer strips.", font=font(16), fill=SOFT)
    rows = []
    with tempfile.TemporaryDirectory() as temp:
        target = Path(temp) / "registered.png"
        for nth, item in enumerate(points):
            source = HERE / item["source"]
            if hashlib.sha256(source.read_bytes()).hexdigest() != item["sourceSHA256"]:
                raise ValueError("Source changed. Re-annotate " + item["id"])
            LAYOUT["register"](source, target)
            x, y = item["chinXY"]
            edges = LAYOUT["measure"](target)["railYLeftRight"]
            ox, oy = 12 + (nth % 2) * 516, 76 + (nth // 2) * 192
            with Image.open(target) as reg:
                crop = reg.crop((100, 306, 470, 451))
            # Keep the original pixels and scale; both samples share the 145x370 crop.
            pen.text((ox, oy), item["id"], fill=INK, font=font(18))
            output.paste(crop, (ox, oy + 26))
            mx, my = ox + x - 100, oy + 26 + y - 306
            pen.ellipse((mx-3, my-3, mx+3, my+3), outline="#f85aa6", width=2)
            row = {**item, "railYLeftRight": edges, "canvas": list(LAYOUT["SIZE"])}
            if None not in edges:
                rail = sum(edges)/2
                gap = rail - y
                low = oy + 26 + round(rail) - 306
                pen.line((mx+9, my, mx+28, my), fill="#f85aa6", width=2)
                pen.line((mx+24, my, mx+24, low), fill="white", width=1)
                pen.line((mx+9, low, mx+28, low), fill="#24d8cd", width=2)
                pen.text((ox+380, oy+64), f"{gap:g} px", fill=INK, font=font(19))
                pen.text((ox+380, oy+95), f"{gap/475:.2%}", fill=SOFT, font=font(15))
                row.update({"gapPx": gap, "gapPercent": round(100*gap/475, 2)})
            else:
                pen.text((ox+380, oy+64), "rail ?", fill=SOFT, font=font(15))
            rows.append(row)
    report = {
        "status": "post-hoc diagnostic; no pass/fail threshold",
        "chinLocation": "Observer selected the bottom centre of the visible chin outline on the registered frame, approximately ±2 design px. Pose guide uses the centre of the light contour.",
        "railLocation": "Mean of the first sustained upper sill pixels measured at the left and right outer strips. Unavailable when either edge is ambiguous.",
        "rows": rows,
    }
    (HERE / "chin-gap.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    output.save(HERE / "chin-gap.png", optimize=True)


if __name__ == "__main__":
    main()
