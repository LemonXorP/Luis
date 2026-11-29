"""Test a separate framing repair on registered black-window artwork; keep first takes."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from layout import measure, SIZE


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fit(source, out):
    before = measure(source)
    report = dict(source='frames/' + source.name, sourceSHA256=digest(source), before=before)
    if before['crownInGuideBand'] and before['bothRailEdgesInGuideBand']:
        return dict(report, status='already-in-band', output=report['source'], outputSHA256=report['sourceSHA256'], after=before)
    crown = before['crownTopY']
    left, right = before['railYLeftRight']
    if None in (crown, left, right) or abs(left - right) > 3 or min(left, right) <= crown:
        return dict(report, status='needs-manual-registration')
    w, h = SIZE
    rail = (left + right) / 2
    # Aim for the middle of the original work order's two tolerance bands.
    target_crown, target_rail = .06 * h, .90 * h
    scale = (target_rail - target_crown) / (rail - crown)
    ty, tx = target_crown - scale * crown, (1 - scale) * w / 2
    if not .85 <= scale <= 1.20:
        return dict(report, status='needs-manual-scale', scale=scale)
    with Image.open(source) as img:
        rgb = np.asarray(img.convert('RGB'))
    # Cropping or extending the outer columns is valid only when they are clear
    # of the character down to the rail. Do not mirror/repeat hair or fingers.
    edge_width = max(2, int(np.ceil(max(0, -tx) / scale)) + 2)
    above_rail = rgb[:min(left, right)-2]
    if max(above_rail[:, :edge_width].max(), above_rail[:, -edge_width:].max()) > 24:
        return dict(report, status='subject-or-detail-at-edge')
    top_rows = max(1, int(np.ceil(max(0, -ty) / scale)) + 1)
    if rgb[:top_rows].max() > 24:
        return dict(report, status='subject-or-detail-at-top')
    # Edge extension uses the existing black surround and flat rail. Padding
    # also supplies bicubic filter taps at source boundaries.
    padding = max(w, h) // 2
    backing = Image.fromarray(np.pad(rgb, ((padding,padding),(padding,padding),(0,0)), mode='edge'))
    inv = (1/scale, 0, padding-tx/scale, 0, 1/scale, padding-ty/scale)
    result = backing.transform(SIZE, Image.Transform.AFFINE, inv, Image.Resampling.BICUBIC)
    result.save(out)
    after = measure(out)
    status = 'framing-repaired' if after['crownInGuideBand'] and after['bothRailEdgesInGuideBand'] else 'missed-target'
    return dict(report, status=status, scaleXY=[scale,scale], translationXY=[tx,ty],
                output='fitted/'+out.name, outputSHA256=digest(out), after=after)


if __name__ == '__main__':
    (HERE/'fitted').mkdir(exist_ok=True)
    inputs = sorted((HERE/'frames').glob('*.png'))
    if not inputs:
        raise SystemExit('Register the native outputs first')
    result = {'stage':'exploratory-framing-rework', 'canvas':SIZE,
              'cases':[fit(p,HERE/'fitted'/p.name) for p in inputs]}
    (HERE/'fit-results.json').write_text(json.dumps(result,indent=2)+'\n')
