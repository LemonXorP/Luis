"""Isolate registration and landmark changes on the exact first two archived movies."""
import argparse
import hashlib
from pathlib import Path
import json
import zipfile

import numpy as np
from PIL import Image

from score_expression import HERE, PLAYER, POLICY, ExpressionMetrics, score
from metrics import TemporalMetrics, image_rgb, rigid_fit, track


class VideoSocketMetrics(ExpressionMetrics):
    """Locate the outer lash tips and star from RGB; no per-frame rig telemetry."""
    def extract(self, rgb, skull=None):
        if skull is None:
            frame = image_rgb(rgb)
            centers = [p[0] for p, _ in self.socket_refs.values()]
            observed = [track(frame, p[0], template, 27)[0]
                        for p, template in self.socket_refs.values()]
            skull = rigid_fit(np.array(centers), np.array(observed))
        return super().extract(rgb, skull)


def audit(evidence=HERE):
    threshold = PLAYER / 'benchmark/temporal/results/thresholds.json'
    if hashlib.sha256(threshold.read_bytes()).hexdigest() != POLICY:
        raise ValueError('Frozen thresholds differ')
    limits = json.loads(threshold.read_bytes())['byHz']['30']
    neutral = np.asarray(Image.open(PLAYER / 'reference-skin/neutral.png').convert('RGB'))
    companion = evidence / 'socket-replay.json'
    socket = json.loads(companion.read_bytes())['runs'] if companion.is_file() else None
    result = {}
    with zipfile.ZipFile(evidence / 'traces.zip') as traces:
        for name in ('before-light-1', 'after-light-1'):
            folder = evidence / 'series'
            trace = traces.read(name + '/trace.json')
            original = json.loads((folder / (name + '.json')).read_bytes())
            conditions = {}
            for key, observer, known in [('A', TemporalMetrics, False),
                                         ('B', TemporalMetrics, True),
                                         ('C', ExpressionMetrics, True),
                                         ('D', VideoSocketMetrics, False)]:
                run = score(folder, trace, name, neutral, limits, observer, known)
                condition = {}
                for zone, rows in run['zones'].items():
                    if key == 'A' and rows != original['zones'][zone]['videoOn30HzGrid']:
                        raise ValueError(f'{name}/{zone}: incumbent replay differs')
                    if key == 'C' and socket is not None and rows != socket[name]['zones'][zone]:
                        raise ValueError(f'{name}/{zone}: companion replay differs')
                    combined = rows['groups']['combined']
                    condition[zone] = {k: combined[k] for k in
                                       ('frameCount', 'validFrames', 'peakFeature', 'peakRatio',
                                        'peakMs', 'state', 'durationAboveMs')}
                conditions[key] = condition
            result[name] = dict(conditions=conditions, observedRgbSha256=run['observedRgbSha256'],
                                traceSha256=run['traceSha256'], rawMovieSha256=run['rawMovieSha256'])
    return dict(conditions={'A': 'RGB-fitted head, iris/star; +/-27px anchor search',
                            'B': 'recorded skull, same iris/star; +/-8px anchor search',
                            'C': 'recorded skull, outer lash/star and visible bilateral iris spacing',
                            'D': 'outer lash/star located in RGB (+/-27px) to fit a rigid head; same width readout as C'},
                thresholdSha256=POLICY, scoreHz=30, comparedIncumbentEveryScoreField=True, comparedCompanionEveryScoreField=(socket is not None),
                runs=result)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--evidence', type=Path, default=HERE)
    args = cli.parse_args()
    path = args.evidence / 'registration-ablation.json'
    path.write_text(json.dumps(audit(args.evidence), indent=2, allow_nan=False) + '\n')
