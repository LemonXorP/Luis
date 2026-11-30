"""Pack and independently rescore the first 30 Hz cheek alerts from a simultaneous pixel acquisition."""
import argparse
import csv
import gzip
import hashlib
from io import BytesIO
import json
from pathlib import Path
import zipfile

import numpy as np
from PIL import Image

from audit_registration import VideoSocketMetrics
from score_expression import ExpressionMetrics, PLAYER, POLICY, rgb_movie, scoreboard
from metrics import TemporalMetrics


def digest(data):
    return hashlib.sha256(data).hexdigest()


def rgb_png(array):
    stream = BytesIO()
    Image.fromarray(array).save(stream, format='PNG')
    return stream.getvalue()


def write_entry(archive, name, data):
    entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    entry.compress_type = zipfile.ZIP_DEFLATED
    archive.writestr(entry, data)


def pack(run, reports, path):
    name = run.name
    report = json.loads((reports / (name+'.json')).read_bytes())
    index = json.loads((reports / (name+'-observed.json')).read_bytes())
    trace = (run/'trace.json').read_bytes()
    if digest(trace) != report['traceSha256'] or digest((run/'screen.mov').read_bytes()) != report['rawVideoSha256']:
        raise ValueError('Acquisition hashes differ')
    movie = reports / index['file']
    if digest(movie.read_bytes()) != index['mkvSha256']:
        raise ValueError('Observed movie differs')
    crops = rgb_movie(movie, 'format=rgb24', 537, 415, 3)
    if digest(crops.tobytes()) != index['rgbSha256']:
        raise ValueError('Observed RGB differs')
    with gzip.open(reports/(name+'-display.csv.gz'),'rt') as fp:
        source = np.array([int(r['sourceFrame']) for r in csv.DictReader(fp)])
    if len(source) != len(crops):
        raise ValueError('Marker/crop count differs')
    frames = {f['id']:f for f in json.loads(trace)['frames']}
    ids = np.asarray(index['rawMarkerIds'])[source]
    pts = np.asarray(index['rawPtsMs'])[source]
    meta = dict(rawVideoSha256=report['rawVideoSha256'], traceSha256=digest(trace),
                observedRgbSha256=index['rgbSha256'], cropXYWH=index['sourceCropXYWH'],
                designCropXYXY=[24,15,561,430], zones={})
    with zipfile.ZipFile(path,'w',zipfile.ZIP_DEFLATED) as archive:
        for zone in ('left','right'):
            s = report['zones'][zone]
            first = s['displayAlertContext'][0]
            # Both cheeks in this measured run first cross on grid sample 2.
            # Earlier unbundled history would change a later window's acceleration/rolling mean.
            if first['gridIndex'] != 2:
                raise ValueError(f'{zone}: first alert requires a longer pre-roll')
            lo,hi = s['paintIdRange']
            available = np.flatnonzero((lo<=ids) & (ids<=hi))
            ticks = np.floor(pts[available]*30/1000+.5+1e-9).astype(int)
            grid = np.arange(ticks[0],ticks[0]+3)
            ordinals = available[np.searchsorted(ticks,grid,side='right')-1]
            if ids[ordinals].tolist() != first['paintIds']:
                raise ValueError('Grid/paint join differs')
            entry = dict(frames=[],originalAlerts={})
            for tick,ordinal in zip(grid,ordinals):
                paint = frames[int(ids[ordinal])]
                row = dict(paintId=paint['id'],canvasSourceId=paint['sourceId'],phase=paint['phase'],
                           skull=paint['skull'],performance=paint['dynamics']['performance'],
                           rafMs=paint['rafMs'],nativeFrame=int(source[ordinal]),ptsMs=float(pts[ordinal]),
                           gridMs=float(1000*tick/30),files={})
                for medium,data in [('canvas',(run/paint['png']).read_bytes()),
                                    ('recording',rgb_png(crops[ordinal]))]:
                    filename=f"{zone}/{medium}-{paint['id']}.png"
                    write_entry(archive,filename,data)
                    row['files'][medium] = dict(path=filename,sha256=digest(data))
                entry['frames'].append(row)
            for medium,field in [('canvas','pairedAppOn30HzGrid'),('recording','videoOn30HzGrid')]:
                entry['originalAlerts'][medium] = [a for a in s[field]['alarms'] if a['index']==2]
            meta['zones'][zone]=entry
        write_entry(archive,'index.json',json.dumps(meta,indent=2)+'\n')


def verify(path):
    threshold = (PLAYER/'benchmark/temporal/results/thresholds.json').read_bytes()
    if digest(threshold)!=POLICY:
        raise ValueError('Threshold hash differs')
    limits = json.loads(threshold)['byHz']['30']
    neutral = np.array(Image.open(PLAYER/'reference-skin/neutral.png').convert('RGB'))
    result = dict(bundleSha256=digest(path.read_bytes()),thresholdSha256=POLICY,zones={},
                  scope='First three 30 Hz grid samples per cheek only. A exactly replays the original alert rows. B/C use logged skull coordinates. D fits outer lash tips and star from RGB. Results concern these selected alert examples, not recall or specificity.',
                  conditions={'A':'RGB-fitted head, iris/star','B':'logged skull, iris/star',
                              'C':'logged skull, outer lash/star','D':'RGB-fitted outer lash/star'})
    with zipfile.ZipFile(path) as archive:
        meta = json.loads(archive.read('index.json'))
        for zone,z in meta['zones'].items():
            observations = {}
            for medium in ('canvas','recording'):
                images = []
                for frame in z['frames']:
                    entry = frame['files'][medium]
                    blob = archive.read(entry['path'])
                    if digest(blob)!=entry['sha256']:
                        raise ValueError('Image digest differs')
                    im = np.array(Image.open(BytesIO(blob)).convert('RGB'))
                    if medium=='recording':
                        full=neutral.copy(); full[15:430,24:561]=im; im=full
                    images.append(im)
                conditions={}
                for name,cls,known in [('A',TemporalMetrics,False),('B',TemporalMetrics,True),
                                       ('C',ExpressionMetrics,True),('D',VideoSocketMetrics,False)]:
                    meter = cls(neutral)
                    rows = [meter.push(f['gridMs'],im,f['skull'] if known else None)
                            for f,im in zip(z['frames'],images)]
                    alerts = scoreboard(rows,limits,30)['alarms']
                    last = [a for a in alerts if a['index']==2]
                    if name=='A' and last!=z['originalAlerts'][medium]:
                        raise ValueError('Incumbent triple differs from the full-run score')
                    conditions[name]=dict(alertsAtThirdSample=last,thirdSampleRatios={
                        k:round(rows[-1][k]/limits[k],5)
                        for k in ('face_contour_speed_iod_s','face_contour_accel_iod_s2','jaw_shape_nme','pose_error_iod')})
                observations[medium]=conditions
            result['zones'][zone]=dict(paintIds=[f['paintId'] for f in z['frames']],media=observations)
    return result


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--bundle',type=Path,required=True)
    cli.add_argument('--run',type=Path)
    cli.add_argument('--reports',type=Path)
    args=cli.parse_args()
    if bool(args.run)!=bool(args.reports):
        cli.error('Specify both --run and --reports to create a bundle.')
    if args.run:
        pack(args.run,args.reports,args.bundle)
    print(json.dumps(verify(args.bundle),indent=2,allow_nan=False))
