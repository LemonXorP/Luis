"""Verify a normal simulator Release package and its launched screenshot against the source artwork."""

import argparse
import hashlib
import json
import plistlib
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
WINDOW = HERE.parents[1]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify(app, screenshot, xcresult, trace_path):
    src = app / "PlayerAssets"
    files = sorted(p for p in src.rglob("*") if p.is_file())
    if len(files) < 45 or (app / "gesture-probe.js").exists():
        raise ValueError("Unexpected Release package")
    bundled = {p.relative_to(src).as_posix(): sha(p) for p in files}
    for key, encoded in bundled.items():
        if sha(WINDOW / key) != encoded:
            raise ValueError("Stale Release asset " + key)
    player = src / "skeletal-player/player.mjs"
    if "createFrameTrace" in player.read_text():
        raise ValueError("Instrumented renderer found in Release")
    trace = json.loads(trace_path.read_text())
    l, t, w, h = trace["viewport"]["art"]
    x0, y0, _, _ = trace["nativeViewport"]
    s = trace["nativeScale"]
    # Transform the master's visible 537 x 415 design-px field back onto the simulator screen.
    art = lambda x, y: (round((x0 + l + w * x / 570) * s), round((y0 + t + h * y / 475) * s))
    rect = (*art(24, 15), *art(561, 430))
    with Image.open(screenshot) as im:
        pix = np.asarray(im.convert("RGB").crop(rect).resize((537, 415), Image.Resampling.BOX), dtype=float)
    with Image.open(WINDOW / "skeletal-player/reference-skin/neutral.png") as im:
        ref = np.asarray(im.convert("RGB").crop((24, 15, 561, 430)), dtype=float)
    corr = float(np.corrcoef(pix.ravel(), ref.ravel())[0, 1])
    if corr < 0.99:
        raise ValueError("The launched screen does not show the expected neutral artwork")
    summary = json.loads(
        subprocess.check_output(
            ["xcrun", "xcresulttool", "get", "test-results", "summary", "--path", str(xcresult)]
        )
    )
    if summary["result"] != "Passed" or summary["passedTests"] != 2 or summary["failedTests"]:
        raise ValueError("The two existing native UI tests must pass")
    with (app / "Info.plist").open("rb") as f:
        info = plistlib.load(f)
    return dict(
        bundleID=info["CFBundleIdentifier"],
        sdk=info["DTSDKName"],
        xcode=info["DTXcodeBuild"],
        sourceAssets=len(bundled),
        sourceVerified=True,
        backendModuleSha256=bundled["skeletal-player/gpu-renderer.mjs"],
        rendererSha256=bundled["skeletal-player/renderer.mjs"],
        characterGestureSha256=bundled["skeletal-player/gesture.mjs"],
        sharedTouchSha256=bundled["touch.mjs"],
        debugGestureProbePackaged=False,
        instrumentedPlayerModule=False,
        tests={k: summary[k] for k in ("result", "passedTests", "failedTests", "skippedTests")},
        simulatorScreenshotSha256=sha(screenshot),
        visibleCropPhysicalXYXY=rect,
        neutralPearson=round(corr, 6),
        neutralRgbMae255=round(float(np.abs(pix - ref).mean()), 4),
    )


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    for name in ("app", "screenshot", "xcresult", "trace", "out"):
        ap.add_argument("--" + name, type=Path, required=True)
    a = ap.parse_args()
    a.out.write_text(json.dumps(verify(a.app, a.screenshot, a.xcresult, a.trace), indent=2) + "\n")
