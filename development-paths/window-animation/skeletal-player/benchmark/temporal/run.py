"""Capture with capture.mjs first. Calibrate on clean development takes before opening holdout."""
import argparse
import csv
import gzip
import hashlib
import io
import json
import subprocess
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

from decision import FLOORS, GROUPS, MARGIN, assess, calibrate
from fixtures import apply_case, cases_for
from metrics import TemporalMetrics

HERE = Path(__file__).resolve().parent
NEUTRAL = HERE.parents[1] / 'reference-skin/neutral.png'

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def load_image(path):
    with Image.open(path) as im:
        return np.asarray(im.convert('RGB'))

def save_json(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False) + '\n')

def renderer_commit(manifest):
    # Resolve provenance against the assets actually served in this capture.
    # A dirty or exported checkout still has the per-file SHA-256 evidence.
    path = HERE.parents[2]
    try:
        commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=path, text=True).strip()
        for name, expected in manifest['sourcesSha256'].items():
            blob = subprocess.check_output(['git', 'show', commit+':development-paths/window-animation'+name],
                                           cwd=path, stderr=subprocess.DEVNULL)
            if hashlib.sha256(blob).hexdigest() != expected:
                return None
        return commit
    except (OSError, subprocess.CalledProcessError):
        return None


def verify_captures(root, manifest):
    if digest(HERE/'capture.mjs') != manifest['captureScriptSha256']:
        raise ValueError('Capture script changed. Regenerate the capture manifest.')
    files = {f['file']:f['rgbaSha256'] for c in manifest['clips'] for f in c['frames']}
    for name, expected in files.items():
        with Image.open(root/name) as im:
            if im.size != (570,475) or hashlib.sha256(im.convert('RGBA').tobytes()).hexdigest() != expected:
                raise ValueError('Capture pixels differ from recorded RGBA for ' + name)


def convert_rows(rows):
    return {key: np.asarray([row[key] for row in rows], dtype=np.float64) for key in rows[0]}

def measure_take(args):
    root, clip = args
    neutral = load_image(NEUTRAL)
    extractor = TemporalMetrics(neutral)
    images, base = {}, {}
    for f in clip['frames']:
        if f['file'] not in images:
            images[f['file']] = load_image(root/f['file'])
        key = (f['file'], tuple(f['skull']))
        if key not in base:
            base[key] = extractor.extract(images[f['file']], f['skull'])
    takes = []
    for fps in (30,60):
        frames = clip['frames'][::60//fps]
        for fixture in cases_for(clip, fps):
            model = TemporalMetrics(neutral)
            rows = []
            for i,f in enumerate(frames):
                changed = False
                t = f['tMs']
                feats = base[(f['file'], tuple(f['skull']))]
                if fixture['kind'] != 'clean' and fixture['startFrame'] <= i < fixture['endFrameExclusive']:
                    original = images[f['file']]
                    candidate = apply_case(original, fixture, t)
                    if candidate is not original and not np.array_equal(candidate, original):
                        changed = True
                        feats = extractor.extract(candidate, f['skull'])
                row = model.push_features(t, feats)
                row['pixel_changed'] = int(changed)
                rows.append(row)
            meta = dict(clip=clip['id'], split=clip['split'], fps=fps, fixture=fixture)
            takes.append((meta, convert_rows(rows)))
    return takes

def summarize(runs, group):
    positive = [r[group] for r in runs if r['fixture']['positive']]
    negative = [r[group] for r in runs if not r['fixture']['positive']]
    tp = sum(int(r['hit']) for r in positive)
    fp = sum(r['state']=='alert' for r in negative)
    return dict(positive=len(positive), negative=len(negative), hit=tp, missed=len(positive)-tp,
                falseAlarm=fp, cleanReview=sum(r['state']=='review' for r in negative),
                cleanPass=sum(r['state']=='clear' for r in negative),
                eventRecall=tp/len(positive) if positive else None,
                cleanAlertRate=fp/len(negative) if negative else None,
                positiveEarlyAlarm=sum(r['earlyAlarm'] for r in positive),
                medianDelayMs=float(np.median([r['delayMs'] for r in positive if r['hit']])) if tp else None)

def score_takes(takes, limits):
    records = []
    for meta, series in takes:
        case = meta['fixture']
        truth = (case['startMs'], case['endMs']) if case['positive'] else None
        result = dict(meta)
        for group in GROUPS:
            result[group] = assess(series, limits[str(meta['fps'])], group, meta['fps'], truth)
        records.append(result)
    return records

def export_frames(takes, path):
    # gzip mtime=0 makes the downloadable evidence reproducible.
    with path.open('wb') as output, gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0) as packed:
        with io.TextIOWrapper(packed, encoding='utf-8', newline='') as handle:
            writer = csv.writer(handle)
            columns = list(takes[0][1])
            writer.writerow(['split','clip','fps','case','kind','positive','affected',*columns])
            for meta, series in takes:
                case = meta['fixture']
                for i,t in enumerate(series['time_ms']):
                    affected = case['positive'] and case['startFrame'] <= i < case['endFrameExclusive']
                    writer.writerow([meta['split'],meta['clip'],meta['fps'],case['id'],case['kind'],
                                     int(case['positive']),int(affected),
                                     *[format(series[k][i],'.8g') for k in columns]])

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--captures', type=Path, required=True)
    parser.add_argument('--out', type=Path, default=HERE/'results')
    parser.add_argument('--jobs', type=int, default=3)
    args = parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    root = args.captures.resolve()
    manifest = json.loads((root/'manifest.json').read_text())
    verify_captures(root,manifest)
    clips = manifest['clips']
    assert len(set(c['eventsSha256'] for c in clips)) == len(clips), 'Duplicate event streams across splits'
    assert all(len(c['frames']) == 2*c['common30HzVerified']-1 for c in clips)
    def measure(split):
        inputs = [(root,c) for c in clips if c['split']==split]
        with ProcessPoolExecutor(max_workers=args.jobs) as pool:
            return [take for batch in pool.map(measure_take,inputs) for take in batch]
    dev = measure('calibration')
    limits = {str(fps):calibrate([s for m,s in dev if m['fps']==fps and not m['fixture']['positive']])
              for fps in (30,60)}
    threshold_file = args.out/'thresholds.json'
    save_json(threshold_file, dict(method='max(floor, maximum on all valid negative calibration frames × margin)',
                                   margin=MARGIN, floors=FLOORS, groups=GROUPS,
                                   clips=[c['id'] for c in clips if c['split']=='calibration'], byHz=limits))
    print('Locked calibration thresholds',digest(threshold_file),flush=True)
    holdout = measure('holdout')
    takes = dev + holdout + measure('audit') + measure('final')
    records = score_takes(takes, limits)
    test = [r for r in records if r['split']=='holdout']
    table = {str(fps):{g:summarize([r for r in test if r['fps']==fps],g) for g in GROUPS} for fps in (30,60)}
    audit = {str(fps):{g:summarize([r for r in records if r['split']=='audit' and r['fps']==fps],g)
                       for g in GROUPS} for fps in (30,60)}
    fresh = {str(fps):{g:summarize([r for r in records if r['split']=='final' and r['fps']==fps],g)
                        for g in GROUPS} for fps in (30,60)}
    export_frames(takes, args.out/'frames.csv.gz')
    report = dict(schema='luis.temporal-shape.v1', baseRenderer=renderer_commit(manifest),
                  browser=manifest['browser'], captureManifestSha256=digest(root/'manifest.json'),
                  policySha256=digest(HERE/'decision.py'), thresholdsSha256=digest(threshold_file),
                  neutralSha256=digest(NEUTRAL), sourceSha256=manifest['sourcesSha256'],
                  codeSha256={f:digest(HERE/f) for f in ('capture.mjs','fixtures.py','metrics.py','decision.py','run.py')},
                  framesSha256=digest(args.out/'frames.csv.gz'), uniqueRgbaFrames=manifest['uniqueRgbaFrames'],
                  sourceClips=[{k:c[k] for k in ('id','split','eventsSha256','eventCount','common30HzVerified')} for c in clips],
                  holdout=table, auditRegression=audit, finalChallenge=fresh, runs=records)
    save_json(args.out/'report.json', report)
    print(json.dumps(table,ensure_ascii=False,indent=2),flush=True)
    from review import export_review
    export_review(args.out, root, clips, takes, records, limits)

if __name__=='__main__':
    main()
