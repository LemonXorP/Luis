"""Deterministic faults applied to observed artwork after rendering.

All areas and amplitudes refer to the original 570 x 475 design space.
A case is an independent variant of a clean take; variants are never stacked.
Positive labels are half-open frame intervals. The first clean return frame can
still have a large *temporal difference* and does not receive a fault label.
"""

from functools import lru_cache
import numpy as np

WIDTH, HEIGHT = 570, 475
# Variants of a take share its gesture, event, corruption site and split.
# The three levels are planned perturbations, not psychophysical thresholds.
SEVERITIES = {
    "silhouette_vertical": (2., 6., 12.),
    "jaw_widen": (3., 8., 16.),
    "silhouette_pop": (2.0, 6.0, 12.0),
    "jaw_collapse": (3.0, 8.0, 16.0),
    "chin_drift": (3.0, 8.0, 15.0),
    "cheek_shear": (3.0, 8.0, 15.0),
    "eye_spacing": (2.0, 5.0, 9.0),
}
TAKES = {
    # start for pulse / sustained jaw / drift / local kink / eye change (ms).
    # Onsets vary relative to press/hold/release in each authored trajectory.
    "final-left-head-right": (1067, 567, 533, 1467, 1600, -1),
    "audit-head-right": (1200, 833, 433, 1033, 1333, 1),
    "cal-head-arc": (900, 700, 400, 1000, 1150, -1),
    "cal-left-press": (1100, 833, 467, 1233, 900, 1),
    "cal-right-handoff": (733, 867, 567, 1133, 1000, -1),
    "hold-right-zig": (833, 933, 533, 1133, 733, -1),
    "hold-head-left": (1033, 1133, 467, 800, 1267, 1),
    "hold-left-right-taps": (1267, 900, 500, 1167, 1033, -1),
}
LEVELS = ("weak", "medium", "strong")


def cases_for(clip, fps):
    """Return event definitions; id is unique across takes and frame rates."""
    if fps not in (30, 60):
        raise ValueError("Expected 30 or 60 Hz")
    ident = clip["id"]
    pulse, jaw, drift, shear, eyes, direction = TAKES[ident]
    # Anchor to a common 30 Hz sample before going to either display clock.
    # A physical one-frame fault is exactly one frame on the chosen display.
    def frame_at(t_ms):
        return round(t_ms * 30 / 1000) * (fps // 30)

    definitions = [
        ("silhouette_pop", pulse, None, "upper_body_contour"),
        ("jaw_collapse", jaw, 767, "bilateral_jaw"),
        ("chin_drift", drift, 1533, "chin"),
        ("cheek_shear", shear, 500, "left_jaw" if direction > 0 else "right_jaw"),
    ]
    if clip["split"] in ("holdout", "audit", "final"):
        definitions.append(("eye_spacing", eyes, 567, "both_eyes"))

    if clip["split"] == "final":
        definitions.extend([("silhouette_vertical", pulse+333, None, "upper_body_contour_vertical"),
                            ("jaw_widen", jaw+467, 667, "bilateral_jaw_expansion")])

    def case(kind, level, amplitude, start, stop, positive, target):
        return {"id":f"{ident}-{fps}-{kind}-{level}", "clip":ident,
                "kind":kind, "level":level, "target":target, "amplitude":amplitude,
                "fps":fps, "positive":positive, "direction":direction,
                "startFrame":start, "endFrameExclusive":stop,
                "startMs":1000*start/fps, "endMs":1000*stop/fps}
    total = (len(clip["frames"])-1) * fps // 60 + 1
    cases = [case("clean", "control", 0, 0, total, False, "none"),
             case("exposure", "control", 4, frame_at(400), frame_at(2000), False, "luminance")]
    for kind, start_ms, duration, target in definitions:
        start = frame_at(start_ms)
        stop = start + 1 if duration is None else start + frame_at(duration)
        for level, amplitude in zip(LEVELS, SEVERITIES[kind]):
            cases.append(case(kind, level, amplitude, start, stop, True, target))
    return cases


def smoothstep(value):
    t = np.clip(value, 0, 1)
    return t*t*(3-2*t)


def envelope(case, frame):
    """Fraction of prescribed amplitude for this sample, zero outside."""
    start, stop = case["startFrame"], case["endFrameExclusive"]
    if frame < start or frame >= stop or case["kind"] == "clean":
        return 0.
    if case["kind"] == "exposure":
        return float(np.sin(np.pi*(frame-start+1)/(stop-start+1))**2)
    if case["kind"] == "chin_drift":
        # About one second of progressive deformation, then a plateau and a soft
        # 200 ms recovery. No large onset/offset discontinuity is needed to detect it.
        elapsed = (frame-start+1)/case["fps"]
        remaining = (stop-frame)/case["fps"]
        return float(smoothstep(elapsed/1.0)*smoothstep(remaining/.2))
    return 1.


@lru_cache(maxsize=16)
def field(kind, direction):
    """Return an inverse-sampling displacement of unit amplitude and fixed bounds."""
    if kind in ("silhouette_pop", "silhouette_vertical"):
        bounds = (26, 15, 554, 418)
    elif kind == "eye_spacing":
        bounds = (154, 215, 419, 320)
    else:
        bounds = (135, 293, 442, 414)
    x0,y0,x1,y1 = bounds
    yy,xx = np.mgrid[y0:y1,x0:x1].astype(np.float32)
    side = xx-287.
    # Leave unaltered texels at all patch edges; sample using global coordinates.
    if kind in ("silhouette_pop", "silhouette_vertical"):
        offset = -direction*smoothstep((yy-15)/8)*smoothstep((416-yy)/32)
        offset *= smoothstep((xx-26)/14)*smoothstep((553-xx)/14)
        axis = int(kind == "silhouette_vertical")
    elif kind in ("jaw_collapse", "jaw_widen"):
        # Contract the lower face bilaterally; both cheeks and jawline move, the
        # eyes, nose bridge and the gripping fingers do not.
        offset = np.sign(side)*smoothstep(np.abs(side)/70) * (-1 if kind=="jaw_widen" else 1)
        offset *= smoothstep((yy-305)/37)*smoothstep((411-yy)/18)*smoothstep((151-np.abs(side))/30)
        axis = 0
    elif kind == "chin_drift":
        offset = -direction*smoothstep((yy-322)/53)*smoothstep((413-yy)/13)
        offset *= smoothstep((111-np.abs(side))/49)
        axis = 1
    elif kind == "cheek_shear":
        # Distort only one contact-side cheek-to-chin arc, around the visible ink.
        center = 204 if direction > 0 else 371
        offset = direction*smoothstep((28-np.abs(yy-355))/20)
        offset *= smoothstep((66-np.abs(xx-center))/31)
        axis = 0
    elif kind == "eye_spacing":
        offset = np.zeros_like(xx)
        for center, sign in [(226,1),(350,-1)]:
            weight = smoothstep((70-np.abs(xx-center))/23)*smoothstep((48-np.abs(yy-267))/17)
            offset += direction*sign*weight
        axis = 0
    else:
        raise ValueError("Unknown fault family " + kind)
    return bounds, axis, yy.astype(np.intp), xx.astype(np.intp), offset


def apply_case(frame, case, t_ms):
    """Return an RGB(A) frame, or the original object for exact zero effect."""
    if frame.shape[:2] != (HEIGHT,WIDTH) or frame.dtype != np.uint8 or frame.shape[2] not in (3,4):
        raise ValueError("Provide observed 570 x 475 RGB(A) uint8 frames")
    index = round(t_ms*case["fps"]/1000)
    scale = envelope(case,index)
    if not scale:
        return frame
    if case["kind"] == "exposure":
        levels = round(case["amplitude"]*scale)
        if not levels:
            return frame
        out = frame.copy()
        out[...,:3] = np.minimum(frame[...,:3].astype(np.uint16)+levels,255).astype(np.uint8)
        return out
    (x0,y0,x1,y1), axis, yy, xx, offset = field(case["kind"],case["direction"])
    shift = offset*(case["amplitude"]*scale)
    # 8-bit fractional coordinate with bilinear interpolation on the changed
    # axis. No whole-frame second resample, including outside the deformed area.
    q = np.rint(shift*256).astype(np.int16)
    if not np.any(q):
        return frame
    first = (xx if axis==0 else yy) + (q//256)
    frac = (q%256).astype(np.uint32)[...,None]
    if axis == 0:
        a,b = frame[yy,first],frame[yy,first+1]
    else:
        a,b = frame[first,xx],frame[first+1,xx]
    result = frame.copy()
    result[y0:y1,x0:x1] = ((a*(256-frac)+b*frac+128)//256).astype(np.uint8)
    return result
