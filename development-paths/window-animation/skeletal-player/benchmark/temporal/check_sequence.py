"""Measure a rendered Apricot PNG sequence using the frozen 30 or 60 Hz policy."""
import argparse
import hashlib
import io
import itertools
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

from decision import GROUPS, assess, observed
from metrics import TemporalMetrics

HERE = Path(__file__).resolve().parent
QUALITY = {'time_ms','dt_ms','tracking_valid','face_valid','silhouette_valid',
           'anchor_min_ncc','missing_contour_fraction'}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def png(path):
    data = path.read_bytes()
    with Image.open(io.BytesIO(data)) as im:
        if im.format != 'PNG':
            raise ValueError(f'Expected PNG at {path}')
        return np.asarray(im.convert('RGB')), digest(data)


def validate_frames(manifest):
    frames = manifest.get('frames') if isinstance(manifest,dict) else None
    if not isinstance(frames,list) or not frames:
        raise ValueError('Manifest requires a nonempty frames array')
    last = -math.inf
    for index, f in enumerate(frames):
        if not isinstance(f,dict) or not isinstance(f.get('image'),str) or not f['image']:
            raise ValueError(f'Frame {index} requires an image path')
        tick = f.get('tMs')
        if type(tick) not in (float,int) or not math.isfinite(tick) or tick <= last:
            raise ValueError(f'Frame {index} needs a finite, strictly increasing tMs')
        if f.get('shot') is not None and type(f['shot']) not in (str,int):
            raise ValueError(f'Frame {index} shot must be a string or integer')
        last = tick
    return frames


def score_shot(frames, index, shot, neutral, base, fps, limits):
    meter = TemporalMetrics(neutral)
    rows, records = [], []
    for f in frames:
        rgb, image_hash = png(base/f['image'])
        rows.append(meter.push(f['tMs'],rgb,f.get('skull')))
        records.append(dict(tMs=f['tMs'],image=f['image'],imageSha256=image_hash,
                            registration='pixels' if f.get('skull') is None else 'skull'))
    series = {k:np.asarray([row[k] for row in rows]) for k in rows[0]}
    # Aligned color differences require a valid registration at BOTH samples.
    # The sill remains in screen coordinates even when the head is unobservable.
    bad_prev_face = np.r_[False,series['face_valid'][:-1] == 0]
    for k in series:
        if k.startswith('comp_') and k != 'comp_sill_mae_per_s':
            series[k][bad_prev_face] = np.nan
    # The frozen policy uses zero-initialized derivatives at the start of a
    # take. Expose absent past samples explicitly to consumers of the matrix.
    for k, values in series.items():
        valid = np.isfinite(values)
        if k not in QUALITY and k != 'comp_sill_mae_per_s':
            valid &= observed(series,k)
        if k.endswith('_mae_per_s') or k.endswith('_speed_iod_s'):
            valid[:1] = False
        if k.endswith('_accel_iod_s2'):
            valid[:2] = False
        for i, record in enumerate(records):
            record.setdefault('metrics',{})[k] = float(values[i]) if valid[i] else None
    groups = {}
    for name, columns in GROUPS.items():
        count = sum(any(r['metrics'][k] is not None for k in columns) for r in records)
        evaluated = series if count else {**series, **{k: np.full(len(records),np.nan) for k in columns}}
        groups[name] = {**assess(evaluated,limits,name,fps),'measuredFrames':count}
    return dict(index=index,shot=shot,startMs=frames[0]['tMs'],endMs=frames[-1]['tMs'],
                medianDtMs=float(np.median(series['dt_ms'][1:])) if len(frames)>1 else None,
                frameCount=len(frames),withinShotPairs=len(frames)-1,
                faceMissingFrames=int(np.count_nonzero(series['face_valid']==0)),
                silhouetteMissingFrames=int(np.count_nonzero(series['silhouette_valid']==0)),
                groups=groups,frames=records)


def run(manifest, neutral_path, threshold_path, fps, base):
    payload = manifest.read_bytes()
    frames = validate_frames(json.loads(payload))
    neutral, neutral_sha = png(neutral_path)
    raw_thresholds = threshold_path.read_bytes()
    policy = json.loads(raw_thresholds)
    if policy.get('groups') != GROUPS:
        raise ValueError('Threshold groups do not match the imported release policy')
    limits = policy['byHz'][str(fps)]
    if any(type(limits.get(k)) not in (int,float) or not math.isfinite(limits[k]) or limits[k]<=0
           for names in GROUPS.values() for k in names):
        raise ValueError('Each released metric needs a finite positive threshold')
    segments = []
    for shot, fragment in itertools.groupby(frames,key=lambda f:f.get('shot')):
        segments.append(score_shot(list(fragment),len(segments),shot,neutral,base,fps,limits))
    return dict(schema='luis.temporal-png-check.v1',fpsThresholdProfile=fps,
                manifestSha256=digest(payload),neutralSha256=neutral_sha,thresholdsSha256=digest(raw_thresholds),
                codeSha256={p.name:digest(p.read_bytes()) for p in (Path(__file__),HERE/'metrics.py',HERE/'decision.py')},
                frameCount=len(frames),shotCount=len(segments),
                scoring='Independent state per contiguous shot. The frozen scorer initializes time derivatives at zero. In the published matrix adjacent measurements with no preceding observation and accelerations with fewer than three observations are null. A one-frame segment has no evidence about continuity.',
                segments=segments)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest',required=True,type=Path,help='JSON object with ordered frames [{image, tMs, skull?, shot?}, ...]')
    parser.add_argument('--neutral',type=Path,default=HERE.parents[1]/'reference-skin/neutral.png')
    parser.add_argument('--thresholds',type=Path,default=HERE/'results/thresholds.json')
    parser.add_argument('--fps',required=True,choices=(30,60),type=int,help='Frozen profile for the input presentation cadence')
    parser.add_argument('--image-root',type=Path,help='Base for relative PNG paths (default: manifest directory)')
    parser.add_argument('--out',required=True,type=Path)
    args = parser.parse_args()
    try:
        report = run(args.manifest,args.neutral,args.thresholds,args.fps,args.image_root or args.manifest.parent)
        args.out.parent.mkdir(parents=True,exist_ok=True)
        args.out.write_text(json.dumps(report,indent=2,ensure_ascii=False,allow_nan=False)+'\n')
    except (OSError,ValueError,KeyError) as exc:
        parser.exit(2,f'{parser.prog}: {exc}\n')
    for s in report['segments']:
        g = s['groups']['combined']
        print(f"Shot {s['index']} ({s['shot']}): {s['frameCount']} frames, {g['state']}, peak ratio {g['peakRatio']} at {g['peakMs']} ms")


if __name__ == '__main__':
    main()
