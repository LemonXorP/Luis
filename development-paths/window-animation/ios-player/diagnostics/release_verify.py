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
    window_count = sum(p.relative_to(src).parts[0] != "fullbody-vtuber" for p in files)
    if window_count < 45 or (app / "gesture-probe.js").exists():
        raise ValueError("Unexpected Release package")
    bundled = {p.relative_to(src).as_posix(): sha(p) for p in files}
    for key, encoded in bundled.items():
        path = Path(key)
        source = (WINDOW.parent / "fullbody-vtuber/player" / path.relative_to("fullbody-vtuber")
                  if path.parts[0] == "fullbody-vtuber" else WINDOW / path)
        if sha(source) != encoded:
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
    if not np.isfinite(corr) or corr < 0.99:
        raise ValueError("The launched screen does not show the expected neutral artwork")
    summary = json.loads(
        subprocess.check_output(
            ["xcrun", "xcresulttool", "get", "test-results", "summary", "--path", str(xcresult)]
        )
    )
    vtuber = "vtuber-motion.mjs" in player.read_text()
    if vtuber and "skeletal-player/vtuber-motion.mjs" not in bundled:
        raise ValueError("VTuber module missing from Release")
    required_tests = {"testBundledComparisonPlays()", "testRealTouchesAndLayerPlayback()"}
    if vtuber:
        required_tests.add("testAutonomousMotionOnlyWhenEnabled()")
    fullbody_source = WINDOW.parent / "fullbody-vtuber/player"
    if "fullbody-vtuber/player/" in (WINDOW / "ios-player/embed-player.sh").read_text():
        expected = {p.relative_to(fullbody_source).as_posix() for p in fullbody_source.rglob("*")
                    if p.is_file() and p.name != ".DS_Store"}
        actual = {k.removeprefix("fullbody-vtuber/") for k in bundled if k.startswith("fullbody-vtuber/")}
        if expected != actual:
            raise ValueError("Full-body source inventory differs from the bundle")
        required_tests.add("testSwitchBetweenWindowAndFullBody()")
    tree = json.loads(subprocess.check_output(
        ["xcrun", "xcresulttool", "get", "test-results", "tests", "--path", str(xcresult)]
    ))
    def test_cases(nodes):
        for node in nodes:
            if node["nodeType"] == "Test Case" and node["result"] == "Passed":
                yield node["nodeIdentifier"]
            yield from test_cases(node.get("children", []))
    passed = set(test_cases(tree["testNodes"]))
    if (summary["result"] != "Passed" or summary["failedTests"] or
            not {"PlayerUITests/" + case for case in required_tests} <= passed):
        raise ValueError(f"Missing required native coverage: {sorted(required_tests)}, observed {sorted(passed)}")
    with (app / "Info.plist").open("rb") as f:
        info = plistlib.load(f)
    activity = {}
    if active_screenshots:
        def read_portrait(path):
            with Image.open(path) as image:
                return np.asarray(image.convert("RGB").crop(rect).resize((537, 415), Image.Resampling.BOX), dtype=float)
        images = [read_portrait(path) for path in active_screenshots]
        if len(images) != 2:
            raise ValueError("Expected two active portrait screenshots")
        correlations = [float(np.corrcoef(image.ravel(), ref.ravel())[0, 1]) for image in images]
        if not all(np.isfinite(value) and value >= .90 for value in correlations):
            raise ValueError("Active screenshot does not contain the expected portrait")
        delta = np.abs(images[0] - images[1])
        mean_delta = float(delta.mean())
        if not vtuber or mean_delta <= 0.01:
            raise ValueError("No autonomous movement observed in the launched Release portrait")
        activity = {"activeScreenshots": {"sha256": [sha(p) for p in active_screenshots],
                    "meanRgbDelta255": round(mean_delta, 4),
                    "pearsonToNeutral": [round(value, 6) for value in correlations],
                    "sillRgbDelta255": round(float(delta[402:412,220:302].mean()), 4)}}
    return dict(
        **activity,
        bundleID=info["CFBundleIdentifier"],
        sdk=info["DTSDKName"],
        xcode=info["DTXcodeBuild"],
        sourceAssets=len(bundled),
        fullBodyAssets=sum(k.startswith("fullbody-vtuber/") for k in bundled),
        playerSha256=sha(player),
        passedCases=sorted(passed),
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
