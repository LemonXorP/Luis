"""Run one isolated native XCUITest + variable-PTS simulator recording and renderer trace."""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
WINDOW = HERE.parents[1]
BUNDLE = "lin.lamd.ApricotWindow.FrameTrace"


def replace_exact(text, old, new):
    if text.count(old) != 1:
        raise ValueError("Unexpected production hook: " + old)
    return text.replace(old, new)


def stage(work, ref, pixels):
    if ref == "working":

        def ignore(path, names):
            return set(names) & {"benchmark", "diagnostics", "__pycache__", ".DS_Store"}

        for name in ("ios-player", "skeletal-player", "examples/apricot"):
            shutil.copytree(WINDOW / name, work / name, ignore=ignore)
        for name in ("touch.mjs", "start-page.js"):
            shutil.copy2(WINDOW / name, work / name)
    else:
        args = [
            "git",
            "archive",
            ref + ":development-paths/window-animation",
            "ios-player",
            "skeletal-player",
            "examples/apricot",
            "touch.mjs",
            "start-page.js",
            ":!skeletal-player/benchmark",
            ":!ios-player/diagnostics",
        ]
        with subprocess.Popen(args, cwd=WINDOW.parents[1], stdout=subprocess.PIPE) as src:
            subprocess.run(["tar", "-xf", "-", "-C", str(work)], stdin=src.stdout, check=True)
            if src.wait():
                raise RuntimeError("git archive failed")
    # Keep both routes from one revision. Single-stage historical checkouts only
    # need the window tree; newer embed-player.sh also packages the sibling.
    if "fullbody-vtuber/player/" in (work / "ios-player/embed-player.sh").read_text():
        sibling = work.parent / "fullbody-vtuber"
        sibling.mkdir()
        if ref == "working":
            shutil.copytree(WINDOW.parent / "fullbody-vtuber/player", sibling / "player")
        else:
            with subprocess.Popen(
                ["git", "archive", ref + ":development-paths/fullbody-vtuber", "player"],
                cwd=WINDOW.parents[1], stdout=subprocess.PIPE,
            ) as src:
                subprocess.run(["tar", "-xf", "-", "-C", str(sibling)], stdin=src.stdout, check=True)
                if src.wait():
                    raise RuntimeError("git archive of fullbody-vtuber failed")
    js = work / "skeletal-player/player.mjs"
    sources = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (work / "skeletal-player").glob("*.mjs")
    }
    sources["../touch.mjs"] = hashlib.sha256((work / "touch.mjs").read_bytes()).hexdigest()
    s = js.read_text()
    s = replace_exact(
        s,
        "  function paint(now) {",
        '  window.traceRendererInfo={backend:renderer.backend??"canvas2d",warmupMs:renderer.warmupMs??0,fallbackReason:renderer.fallbackReason??null};\n  const traceRecord=createFrameTrace('
        + str(pixels).lower()
        + ");\n  function paint(now) {\n    const traceStart=performance.now();",
    )
    s = replace_exact(
        s,
        "    if (key !== lastPoseKey) {",
        "    const traceChanged=key !== lastPoseKey, traceDrawStart=performance.now();\n    if (key !== lastPoseKey) {",
    )
    s = replace_exact(
        s, "    lastFrame = frame;", "    const traceDrawEnd=performance.now();\n    lastFrame = frame;"
    )
    s = replace_exact(
        s,
        "    if (mode === 'playing' || (mode === 'manual' && frame.transitioning)) schedule();",
        "    traceRecord({now,start:traceStart,drawStart:traceDrawStart,drawEnd:traceDrawEnd,changed:traceChanged,frame,view,zone,character,pose:lastBonePose});\n    if (mode === 'playing' || (mode === 'manual' && frame.transitioning)) schedule();",
    )
    s = replace_exact(
        s,
        "      const accepted = touch.down(id, x, y, art.getBoundingClientRect(), now);",
        '      traceDispatch.push({type:"down",id,x,y,tMs:now});\n      const accepted = touch.down(id, x, y, art.getBoundingClientRect(), now);',
    )
    s = replace_exact(
        s,
        "    move: (id,x,y,at) => touch.move(id,x,y,at),",
        '    move: (id,x,y,at) => {traceDispatch.push({type:"move",id,x,y,tMs:at??performance.now()});return touch.move(id,x,y,at);},',
    )
    s = replace_exact(
        s,
        "    up: (...args) => touch.up(...args),",
        '    up: (id,at,...rest) => {traceDispatch.push({type:"up",id,tMs:at,rest});return touch.up(id,at,...rest);},',
    )
    js.write_text("const traceDispatch=[];\n" + (HERE / "trace.js").read_text() + "\n" + s)
    ios = work / "ios-player"
    host = ios / "App/AppDelegate.swift"
    s = replace_exact(
        host.read_text(),
        "        configuration.allowsInlineMediaPlayback = true",
        '        configuration.userContentController.addScriptMessageHandler(TraceSink(), contentWorld:.page, name:"traceFile")\n        configuration.allowsInlineMediaPlayback = true',
    )
    host.write_text(s + "\n" + (HERE / "TraceSink.swift").read_text())
    shutil.copy2(HERE / "TraceUITest.swift", ios / "UITests/PlayerUITests.swift")
    proj = ios / "ApricotWindow.xcodeproj/project.pbxproj"
    proj.write_text(proj.read_text().replace("lin.lamd.ApricotWindow", BUNDLE))
    return sources


def prepare(source, ref, mode, device, build_log):
    source = source / "window-animation"
    source.mkdir()
    sources = stage(source, ref, mode == "pixels")
    build = [
        "xcodebuild",
        "-project",
        str(source / "ios-player/ApricotWindow.xcodeproj"),
        "-scheme",
        "ApricotWindow",
        "-destination",
        "id=" + device,
        "-parallel-testing-enabled",
        "NO",
        "-derivedDataPath",
        str(source / "Derived"),
    ]
    with build_log.open("w") as log:
        subprocess.run([*build, "build-for-testing"], stdout=log, stderr=subprocess.STDOUT, check=True)
    return build, sources


def capture_run(build, sources, out, mode, device, test="testTrace", vtuber=None):
    if vtuber is not None:
        test += {"on": "VTuberOn", "off": "VTuberOff"}[vtuber]
    (out / "sources.json").write_text(json.dumps(sources, indent=2) + "\n")
    # Isolated diagnostic bundle. Remove traces left in this test container only.
    existing = subprocess.run(
        ["xcrun", "simctl", "get_app_container", device, BUNDLE, "data"], capture_output=True, text=True
    )
    if existing.returncode == 0:
        old = Path(existing.stdout.strip()) / "Documents/FrameTrace"
        if old.exists():
            shutil.rmtree(old)
    with (out / "record.log").open("w") as rec_log:
        rec = subprocess.Popen(
            ["xcrun", "simctl", "io", device, "recordVideo", "--codec=h264", str(out / "screen.mov")],
            stdout=rec_log,
            stderr=subprocess.STDOUT,
        )
        try:
            time.sleep(0.6)
            with (out / "test.log").open("w") as log:
                subprocess.run(
                    [
                        *build,
                        "-resultBundlePath",
                        str(out / "test.xcresult"),
                        "-only-testing:ApricotWindowUITests/PlayerUITests/" + test,
                        "test-without-building",
                    ],
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    check=True,
                )
        finally:
            rec.send_signal(signal.SIGINT)
            rec.wait(timeout=30)
    container = subprocess.check_output(
        ["xcrun", "simctl", "get_app_container", device, BUNDLE, "data"], text=True
    ).strip()
    captured = Path(container) / "Documents/FrameTrace"
    shutil.copy2(captured / "trace.json", out / "trace.json")
    if mode == "pixels":
        shutil.copytree(captured / "frames", out / "frames")
    data = json.loads((out / "trace.json").read_text())
    if vtuber is not None and data.get("vtuber") is not (vtuber == "on"):
        raise ValueError(f"Expected VTuber {vtuber}, observed checkbox {data.get('vtuber')!r}")
    rows = data["frames"]
    if len(rows) < 4 or len([e for e in data["dispatches"] if e["type"] == "down"]) != 3:
        raise ValueError("Incomplete pointer trace")
    if mode == "pixels" and any(not (out / f["png"]).is_file() for f in rows):
        raise ValueError("A referenced original canvas frame is missing")
    print(
        f"{mode}: {len(data['frames'])} paints, {len(data['dispatches'])} delivered input events", flush=True
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", required=True, help="git commit or working")
    ap.add_argument("--mode", choices=("light", "pixels"), required=True)
    ap.add_argument("--device", required=True)
    ap.add_argument("--vtuber", choices=("on", "off"), help="Force the performance layer on a supporting build")
    ap.add_argument("--long-drag", action="store_true", help="Use 25 UIKit points/s on the same paths")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument(
        "--start-after-file",
        type=Path,
        help="Optional signal from the host after other benchmark work is idle",
    )
    args = ap.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="apricot-trace-src-") as src:
        source = Path(src)
        build, sources = prepare(source, args.source, args.mode, args.device, out / "build.log")
        if args.start_after_file:
            print("Build ready. Waiting for sampling window.", flush=True)
            while not args.start_after_file.exists():
                time.sleep(0.5)
        capture_run(
            build, sources, out, args.mode, args.device, "testLongTrace" if args.long_drag else "testTrace", args.vtuber
        )


if __name__ == "__main__":
    main()
