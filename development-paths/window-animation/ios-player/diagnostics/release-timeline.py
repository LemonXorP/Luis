"""Trace each submitted and recorded relaxation state against the actual pointer release."""

import argparse
import bisect
import csv
import gzip
import hashlib
import json
import math
from pathlib import Path


def rounded(x):
    return round(x, 3)


def score_run(run, reports):
    trace_path = run / "trace.json"
    trace = json.loads(trace_path.read_bytes())
    score = json.loads((reports / (run.name + ".json")).read_bytes())
    assert hashlib.sha256(trace_path.read_bytes()).hexdigest() == score["traceSha256"]
    with gzip.open(reports / (run.name + "-display.csv.gz"), "rt") as src:
        stamped = [
            (float(r["sourcePtsMs"]), int(r["sourceFrame"]), int(r["paintId"])) for r in csv.DictReader(src)
        ]
    byid = {f["id"]: f for f in trace["frames"]}
    delta = score["clockOffsetMedianMs"]
    results = {}
    lifts = [e for e in trace["dispatches"] if e["type"] == "up"]
    for zone, up in zip(("head", "left", "right"), lifts):
        t = up["tMs"]
        low, high = score["zones"][zone]["paintIdRange"]
        # startMs records JS execution; a scheduled RAF timestamp can precede up
        # for the first release paint. The input model clamps this age to zero.
        paints = [f for f in byid.values() if low <= f["id"] <= high]
        baseline = [f for f in paints if f["startMs"] <= t and f["zone"] == zone and f["phase"] != "release"][
            -1
        ]
        held = baseline["offsets"][zone]

        def paint_state(f):
            s = f["offsets"][zone]
            shift = math.hypot((s["x"] - held["x"]) * 570, (s["y"] - held["y"]) * 475)
            return dict(
                id=f["id"],
                sourceId=f["sourceId"],
                phase=f["phase"],
                sampleAgeMs=rounded(f["rafMs"] - t),
                doneAgeMs=rounded(f["endMs"] - t),
                localDesignPx=round(shift, 4),
                pressure=round(f["dynamics"]["pressure"][zone], 5),
            )

        app = [paint_state(f) for f in paints if f["id"] > baseline["id"] and f["startMs"] >= t]
        rows = [r for r in stamped if low <= r[2] <= high]

        def media(r, ms):
            pts, i, key = r
            return {
                **paint_state(byid[key]),
                "nativeFrame": i,
                "nativePtsMs": pts,
                "presentAgeEstimateMs": rounded(pts - delta - t),
                "gridMs": rounded(ms),
                "gridAgeEstimateMs": rounded(ms - delta - t),
            }

        native = [media(r, r[0]) for r in rows]
        # Same nearest-tick quantization and "last at this tick" rule as paired_analysis.
        ticks = [math.floor(r[0] * 30 / 1000 + 0.500000001) for r in rows]
        grid = [
            media(rows[bisect.bisect_right(ticks, k) - 1], k * 1000 / 30)
            for k in range(ticks[0], ticks[-1] + 1)
        ]

        def describe(block):
            post = [r for r in block if r["id"] > baseline["id"] and r["sampleAgeMs"] >= -5]
            first_release = next((r for r in post if r["phase"] == "release"), None)
            return dict(
                firstRelease=first_release,
                firstPointOnePx=next((r for r in post if r["localDesignPx"] >= 0.1), None),
                firstOnePx=next((r for r in post if r["localDesignPx"] >= 1.0), None),
                earlyRows=[r for r in post if r["sampleAgeMs"] <= 110][:12],
            )

        alarms = []
        for a in score["zones"][zone]["videoOn30HzGrid"]["alarms"]:
            i = a["index"]
            if abs(grid[i]["gridMs"] - a["tMs"]) > 0.01:
                raise AssertionError("Different 30Hz sample selection")
            alarms.append(dict(ratios=a["ratios"], threeGridSources=grid[max(0, i - 2) : i + 1]))
        results[zone] = dict(
            upAppMs=rounded(t),
            lastHeldId=baseline["id"],
            raw=describe(app),
            native=describe(native),
            grid30=describe(grid),
            alarms=alarms,
        )
    return dict(
        traceSha256=score["traceSha256"], clockResidualP95Ms=score["clockResidualMs"]["p95"], zones=results
    )


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--series", type=Path, required=True)
    ap.add_argument("--reports", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    runs = {
        d.name: score_run(d, args.reports)
        for d in sorted(args.series.iterdir())
        if (d / "trace.json").is_file()
    }
    args.out.write_text(
        json.dumps(
            dict(
                method="The real input dispatcher up defines zero. sampleAgeMs comes directly from the source RAF clock; native frame ID is decoded optically. presentAgeEstimateMs aligns the independently recorded PTS with the app via the median offset. The 30 Hz sample selects the latest source rounded to each native tick. localDesignPx is the length of the change in commanded local offset from the held position in original design pixels. GPU draw completion at the display and human-visible onset are separate measurements.",
                runs=runs,
            ),
            indent=2,
        )
        + "\n"
    )
