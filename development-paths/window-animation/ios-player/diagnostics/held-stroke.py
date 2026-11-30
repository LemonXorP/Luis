"""Measure how far a real finger travels before the submitted local bone reacts."""

import argparse
import hashlib
import json
import math
from pathlib import Path


def analyse(path):
    data = path.read_bytes()
    take = json.loads(data)
    frames = take["frames"]
    results = {}
    start_events = [e for e in take["events"] if e["type"] == "pointerdown"]
    if len(start_events) != 3:
        raise ValueError("Expected head, left cheek and right cheek")
    for zone, down in zip(("head", "left", "right"), start_events):
        events = [e for e in take["events"] if e["pointerId"] == down["pointerId"]]
        previous = down["x"], down["y"]
        moves = []
        for event in events:
            point = event["x"], event["y"]
            if event["type"] == "pointermove" and point != previous:
                moves.append(event)
                previous = point
        if len(moves) < 2:
            raise ValueError("Missing actual moving input")
        start, finish = moves[0]["tMs"], moves[-1]["tMs"]
        baseline = [p for p in frames if p["zone"] == zone and p["rafMs"] < start][-1]
        if baseline["phase"] != "press":
            raise ValueError("Need a still, held baseline before the first moving event")
        # Use the axis followed by this gesture in the 570×475 scene, inclusive of
        # anisotropic presentation scale. The original three XCUI paths are horizontal.
        _, _, w, h = take["viewport"]["art"]
        vx = (moves[-1]["x"] - down["x"]) * 570 / w
        vy = (moves[-1]["y"] - down["y"]) * 475 / h
        norm = math.hypot(vx, vy)
        if not norm:
            raise ValueError("This onset benchmark requires a non-zero endpoint displacement")
        ux, uy = vx / norm, vy / norm

        def travel(frame):
            old = baseline["offsets"][zone]
            now = frame["offsets"][zone]
            return (now["x"] - old["x"]) * 570 * ux + (now["y"] - old["y"]) * 475 * uy

        moving = [p for p in frames if p["zone"] == zone and start <= p["rafMs"] <= finish and p["changed"]]

        def first(predicate):
            frame = next((p for p in moving if predicate(p)), None)
            if frame is None:
                return None
            prior = [e for e in moves if e["tMs"] <= frame["endMs"]]
            e = prior[-1] if prior else down
            return dict(
                frameId=frame["id"],
                callbackSinceFirstMoveMs=round(frame["rafMs"] - start, 3),
                drawReturnSinceFirstMoveMs=round(frame["drawEndMs"] - start, 3),
                signedLocalDesignPx=round(travel(frame), 5),
                fingerDistanceCssPx=round(math.hypot(e["x"] - down["x"], e["y"] - down["y"]), 3),
            )

        results[zone] = dict(
            movingWindowMs=round(finish - start, 3),
            baselineFrame=baseline["id"],
            changedDraws=len(moving),
            drag=first(lambda f: f["phase"] == "drag"),
            thresholds={str(d): first(lambda f: travel(f) >= d) for d in (0.1, 0.5, 1.0)},
        )
    return dict(traceSha256=hashlib.sha256(data).hexdigest(), zones=results)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", nargs=2, action="append", metavar=("LABEL", "TRACE_JSON"), required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    result = dict(
        method="Time zero is the first received pointer move with a changed coordinate. A source must actually be submitted during the moving window. Local bone travel is the projection of its offset relative to the last press frame on the native drag direction, in design pixels. RAF and draw return use the app clock. Human perception and physical display latency are not measured.",
        runs={name: analyse(Path(path)) for name, path in args.run},
    )
    args.out.write_text(json.dumps(result, indent=2) + "\n")
