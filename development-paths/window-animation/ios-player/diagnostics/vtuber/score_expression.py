"""Apply the socket-aware companion scorer to the preselected first recorded A/B pair."""
import argparse
import csv
import gzip
import hashlib
import json
import sys
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
DIAGNOSTICS = HERE.parent
PLAYER = DIAGNOSTICS.parents[1] / 'skeletal-player'
sys.path[:0] = [str(DIAGNOSTICS), str(PLAYER / 'benchmark/vtuber')]
from paired_analysis import rgb_movie, scoreboard
from expression_gate import ExpressionMetrics, POLICY


def score(folder, trace, name, neutral, limits, observer=ExpressionMetrics, use_skull=True):
    report = json.loads((folder / (name + '.json')).read_bytes())
    index = json.loads((folder / (name + '-observed.json')).read_bytes())
    movie = folder / index['file']
    if hashlib.sha256(movie.read_bytes()).hexdigest() != index['mkvSha256']:
        raise ValueError('Observed file differs')
    if hashlib.sha256(trace).hexdigest() != report['traceSha256']:
        raise ValueError('Trace differs')
    images = rgb_movie(movie, 'format=rgb24', 537, 415, 3)
    if hashlib.sha256(images.tobytes()).hexdigest() != index['rgbSha256']:
        raise ValueError('Scorer input differs')
    ids = np.array(index['rawMarkerIds']); pts = np.array(index['rawPtsMs'])
    paints = {r['id']: r for r in json.loads(trace)['frames']}
    # The archival preprocessor selects the longest chronological stretch of IDs.
    # Use its committed CSV, which retains original movie frame ordinals.
    with gzip.open(folder / (name+'-display.csv.gz'), 'rt') as f:
        registered = [int(r['sourceFrame']) for r in csv.DictReader(f)]
    if len(registered) != len(images):
        raise ValueError('Frame index differs')
    positions = dict(zip(registered, range(len(images))))
    out = {}
    for zone, s in report['zones'].items():
        lo, hi = s['paintIdRange']
        src = np.array([i for i in registered if lo <= ids[i] <= hi])
        ticks = np.floor(pts[src] * 30 / 1000 + .5 + 1.e-9).astype(int)
        grid = np.arange(ticks[0], ticks[-1]+1)
        selected = src[np.searchsorted(ticks, grid, side='right') - 1]
        meter = observer(neutral)
        rows = []
        for tick, i in zip(grid, selected):
            rgb = neutral.copy()
            rgb[15:430,24:561] = images[positions[i]]
            skull = paints[ids[i]]['skull'] if use_skull else None
            rows.append(meter.push(1000*tick/30, rgb, skull))
        out[zone] = scoreboard(rows, limits, 30)
        if len(rows) != s['videoOn30HzGrid']['groups']['combined']['frameCount']:
            raise ValueError('Camera-grid windows differ')
    return {'traceSha256':report['traceSha256'],'rawMovieSha256':report['rawVideoSha256'],
            'observedRgbSha256':index['rgbSha256'], 'zones':out}


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--evidence',type=Path,default=HERE)
    args = cli.parse_args()
    policy = PLAYER / 'benchmark/temporal/results/thresholds.json'
    if hashlib.sha256(policy.read_bytes()).hexdigest() != POLICY:
        raise ValueError('Frozen threshold file changed')
    limits = json.loads(policy.read_bytes())['byHz']['30']
    path = PLAYER / 'reference-skin/neutral.png'
    neutral = np.array(Image.open(path).convert('RGB'))
    with zipfile.ZipFile(args.evidence/'traces.zip') as tr:
        runs = {n:score(args.evidence/'series',tr.read(n+'/trace.json'),n,neutral,limits)
                for n in ['before-light-1','after-light-1']}
    result = {'thresholdSha256':POLICY, 'model':'ExpressionMetrics; same measured paint IDs, 30 Hz rows and native RGB as incumbent; recorded skull supplies coordinates. First paired short trial only.', 'runs':runs}
    (args.evidence/'socket-replay.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n')
