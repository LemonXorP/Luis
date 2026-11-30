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


def verify(app, screenshot, xcresult, trace_path, active_screenshots=()):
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
    vtuber = "vtuber-motion.mjs" in player.read_text()
    if vtuber and "skeletal-player/vtuber-motion.mjs" not in bundled:
        raise ValueError("VTuber module missing from Release")
    expected_tests = 3 if vtuber else 2
    if summary["result"] != "Passed" or summary["passedTests"] != expected_tests or summary["failedTests"]:
        raise ValueError(f"Expected {expected_tests} passing native UI tests")
    with (app / "Info.plist").open("rb") as f:
        info = plistlib.load(f)
    activity = {}
    if active_screenshots:
        def read_portrait(path):
            with Image.open(path) as image:
                return np.asarray(image.convert("RGB").crop(rect).resize((537, 415), Image.Resampling.BOX), dtype=float)
        delta = np.abs(read_portrait(active_screenshots[0]) - read_portrait(active_screenshots[1]))
        mean_delta = float(delta.mean())
        if not vtuber or mean_delta <= 0.01:
            raise ValueError("No autonomous movement observed in the launched Release portrait")
        activity = {"activeScreenshots": {"sha256": [sha(p) for p in active_screenshots],
                    "meanRgbDelta255": round(mean_delta, 4),
                    "sillRgbDelta255": round(float(delta[402:412,220:302].mean()), 4)}}
    return dict(
        **activity,
        bundleID=info["CFBundleIdentifier"],
        sdk=info["DTSDKName"],
        xcode=info["DTXcodeBuild"],
        sourceAssets=len(bundled),
        sourceVerified=True,
        backendModuleSha256=bundled["skeletal-player/gpu-renderer.mjs"],
        rendererSha256=bundled["skeletal-player/renderer.mjs"],
        characterGestureSha256=bundled["skeletal-player/gesture.mjs"],
        sharedTouchSha256=bundled["touch.mjs"],
        **({"vtuberModuleSha256": bundled["skeletal-player/vtuber-motion.mjs"]} if vtuber else {}),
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
    ap.add_argument("--active-screenshots", type=Path, nargs=2, default=(), help="Two untapped samples from the running VTuber Release")
    a = ap.parse_args()
    a.out.write_text(json.dumps(verify(a.app, a.screenshot, a.xcresult, a.trace, a.active_screenshots), indent=2) + "\n")
