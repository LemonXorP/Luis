"""Score immutable historical renders with the frozen browser policy, using RGB only."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from decision import GROUPS, assess
from metrics import ROIS, TemporalMetrics

HERE = Path(__file__).resolve().parent
EVENTS = {'press': (11, 12, 36), 'reversal': (65, 66, 83), 'release': (83, 84, 100)}
PATCH = {'head': 'crown', 'left': 'left_cheek', 'right': 'right_cheek'}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pixels(path):
    with Image.open(path) as source:
        return np.asarray(source.convert('RGB'))


def event_motion(clip, images, zone):
    # Visible movement at the exact event, relative to the endpoint of that
    # stage. Read the local skin, not commanded displacement or model vertices.
    l, t, r, b = ROIS[PATCH[zone]]
    result = {}
    for name, (before, event, settled) in EVENTS.items():
        def crop(tick):
            return pixels(images / (clip['frames'][tick] + '.png'))[t:b, l:r].astype(float)
        baseline = crop(before)
        def mae(tick):
            return np.abs(crop(tick) - baseline).mean()
        travel = mae(settled)
        result[name] = dict(eventMs=round(event*1000/60, 3), localPlateauMae255=round(travel, 5),
                            eventFraction=round(mae(event)/travel, 4) if travel else None,
                            nextFrameFraction=round(mae(event+1)/travel, 4) if travel else None)
    return result


def score(cache, dest):
    manifest = json.loads((cache/'manifest.json').read_bytes())
    policy = json.loads((HERE/'results/report.json').read_bytes())
    limits = (HERE/'results/thresholds.json').read_bytes()
    assert policy['thresholdsSha256'] == digest(limits)
    for filename in ('decision.py', 'metrics.py'):
        assert policy['codeSha256'][filename] == digest((HERE/filename).read_bytes())
    assert policy['neutralSha256'] == manifest['neutralSha256']['current']
    thresholds = json.loads(limits)['byHz']
    images = cache/'frames'
    tests = []
    for clip in manifest['clips']:
        version, zone = clip['version'], clip['zone']
        reader = TemporalMetrics(pixels(cache/(version+'-neutral.png')))
        # Cache independent image measurements per distinct PNG, then give both
        # sampled timelines their own derivative history. No skull telemetry.
        features = {key: reader.extract(pixels(images/(key+'.png'))) for key in set(clip['frames'])}
        report = dict(version=version, zone=zone, localPixelResponse=event_motion(clip, images, zone),
                      framesSha256=digest(''.join(clip['frames']).encode()), byHz={})
        for fps in (30, 60):
            meter = TemporalMetrics(pixels(cache/(version+'-neutral.png')))
            rows = [meter.push_features(i*1000/fps, features[key])
                    for i,key in enumerate(clip['frames'][::60//fps])]
            series = {k: np.array([row[k] for row in rows]) for k in rows[0]}
            scores = {k: assess(series, thresholds[str(fps)], k, fps) for k in GROUPS}
            report['byHz'][str(fps)] = dict(sampleCount=len(rows),
                                            minAnchorNcc=round(float(min(series['anchor_min_ncc'])),4),
                                            groups=scores)
        tests.append(report)
    output = dict(schema='luis.historical-temporal.v1', browser=manifest['browser'],
                  commits=manifest['commits'], neutralSha256=policy['neutralSha256'],
                  thresholdsSha256=policy['thresholdsSha256'], scorerSha256={
                      f: digest((HERE/f).read_bytes()) for f in ('metrics.py','decision.py','history_score.py','history.mjs')},
                  sourceContactResponseSha256=manifest['sourceTraceSha256'],
                  registration='No skull telemetry for either player. Pixel-only rigid fit from lower irises and star.',
                  sampling='Draw 101 frames at 60 Hz; 30 Hz is offline decimation of these same renders.',
                  interpretation='The event fractions are local, screen-coordinate RGB MAE divided by the settled MAE since the last pre-event frame. Independent observations; they are not part of the frozen gate. There is no per-frame human label or inferred error rate for these historical clips.',
                  inputByZone={c['zone']: c['events'] for c in manifest['clips'] if c['version']=='current'},
                  sourcesSha256=manifest['sourcesSha256'], runs=tests)
    dest.parent.mkdir(parents=True,exist_ok=True)
    dest.write_text(json.dumps(output,ensure_ascii=False,indent=2,allow_nan=False)+'\n')


if __name__ == '__main__':
    score(Path(sys.argv[1]), Path(sys.argv[2]))
