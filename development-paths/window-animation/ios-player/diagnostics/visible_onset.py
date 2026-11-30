"""Measure screen-only motion onset relative to the pre-drag held appearance."""
import argparse
import csv
import hashlib
import subprocess
import gzip
import json
from pathlib import Path

import numpy as np

from paired_analysis import HERE, art_rect, compact, gestures, rgb_movie, sha

# Boxes use full 570x475 design coordinates. The whole lower face is used for
# both cheek gestures so the native touch circle can be excluded symmetrically.
REGIONS = {'head': (100, 32, 470, 238), 'left': (150, 228, 430, 405), 'right': (150, 228, 430, 405)}
LEVELS = (.35, .7, 1.4)


def measure(run, json_report, output, save_archive=False, compact_archive=None):
    trace = json.loads((run/'trace.json').read_text())
    report = json.loads(json_report.read_text())
    if sha(run/'trace.json') != report['traceSha256'] or (not compact_archive and sha(run/'screen.mov') != report['rawVideoSha256']):
        raise ValueError('Trace or recording does not correspond to the submitted alignment report')
    csv_path = json_report.with_name(json_report.stem+'-display.csv.gz')
    with gzip.open(csv_path,'rt') as obs:
        observations=list(csv.DictReader(obs))
    original_pts = np.array([float(r['sourcePtsMs']) for r in observations])
    origin = report['clockOffsetMedianMs']
    jitter = report['clockResidualMs']['p95']
    l,t,w,h = art_rect(trace)
    keep='+'.join(f"eq(n,{r['sourceFrame']})" for r in observations)
    if compact_archive:
        lowpass=rgb_movie(compact_archive,'format=rgb24',179,138,3).astype('float32')
    else:
        chips=rgb_movie(run/'screen.mov',f"select='{keep}',format=rgb24,crop={w}:{h}:{l}:{t}:exact=1,scale=537:415:flags=area",537,415,3)
        lowpass=np.array([compact(c) for c in chips])
    if len(lowpass)!=len(observations):raise ValueError('Mismatch between cropped RGB observations and source timestamps')
    output.parent.mkdir(parents=True,exist_ok=True)
    rgb=lowpass.astype('uint8').tobytes()
    rgb_hash=hashlib.sha256(rgb).hexdigest()
    if save_archive:
        dest=output.with_suffix('.mkv')
        subprocess.run(['ffmpeg','-v','error','-y','-f','rawvideo','-framerate','30',
            '-pixel_format','rgb24','-video_size','179x138','-i','pipe:0','-an','-c:v','libx264rgb',
            '-qp','0','-preset','fast','-threads','2',str(dest)],input=rgb,check=True)
        restored=rgb_movie(dest,'format=rgb24',179,138,3)
        if hashlib.sha256(restored.tobytes()).hexdigest()!=rgb_hash:raise ValueError('Lossless restoration failed')
    # Use actual thumbnail pixel centres in full design coordinates.
    yy,xx=np.mgrid[:138,:179]
    x=24+(xx+.5)*537/179
    y=15+(yy+.5)*415/138
    area=trace['viewport']['character']
    summaries={}
    for zone,down,up,moves in gestures(trace):
        l,t,r,b=REGIONS[zone]
        mask=(x>=l)&(x<r)&(y>=t)&(y<b)
        ox,oy,aw,ah=area
        for event in [down,*moves,up]:
            px=(event['x']-ox)*570/aw;py=(event['y']-oy)*475/ah
            mask &= ((x-px)**2+(y-py)**2)>30**2
        if mask.sum()<100:raise ValueError('Insufficient observed area outside the finger path')
        def at_shift(shift):
            start=moves[0]['tMs']+origin+shift
            stop=moves[-1]['tMs']+origin+shift
            previous=np.flatnonzero(original_pts<start)
            if not len(previous):raise ValueError('Missing held baseline')
            before=previous[-1]
            ix=np.flatnonzero((original_pts>=start)&(original_pts<stop))
            # Ignore any release or recovery after the true drag window.
            ref=lowpass[before][mask]
            errors=np.array([float(np.abs(lowpass[i][mask]-ref).mean()) for i in ix])
            def hit(level):
                ok=errors>=level
                span=np.flatnonzero(ok[:-1]&ok[1:])
                if not len(span):return None
                pos=int(span[0])
                j=ix[pos]
                prev=ix[pos-1] if pos else before
                return dict(firstObservedMs=round(float(original_pts[j]-start),3),
                            sincePriorObservationMs=round(float(original_pts[j]-original_pts[prev]),3),
                            crossingIntervalMs=[round(float(max(0,original_pts[prev]-start)),3),
                                                round(float(original_pts[j]-start),3)],
                            pairNativeFrames=[int(observations[j]['sourceFrame']),int(observations[ix[pos+1]]['sourceFrame'])],
                            firstPaintId=int(observations[j]['paintId']),firstMae=round(float(errors[pos]),4))
            return dict(durationMs=round(stop-start,3),
                        baselineNativeFrame=int(observations[before]['sourceFrame']),
                        baselineAgeMs=round(float(start-original_pts[before]),3),
                        samples=len(ix),peakMae=round(float(errors.max()),4) if len(ix) else None,
                        at={str(level):hit(level) for level in LEVELS},
                        atFractionOfPeak={str(q):hit(float(errors.max())*q) if len(ix) and errors.max()>0 else None
                                          for q in (.05,.1)})
        summaries[zone]=dict(regionDesignXYXY=REGIONS[zone],thumbnailPixels=int(mask.sum()),nominal=at_shift(0),
                             earlier=at_shift(-jitter),later=at_shift(jitter))
    answer=dict(schema='luis.simulator.visible-drag-onset.v1',sourceRun=run.name,sourceSha256=report['rawVideoSha256'],
                lowpassRgbSha256=rgb_hash,sourceTraceSha256=report['traceSha256'],alignmentReportSha256=sha(json_report),
                levelsRgb255=LEVELS,primaryLevel=.7,sensitivityMs=jitter,
                method='Raw simctl crop, design-space area sampling and box-downsample to 179x138. Compare ROI RGB to last observation strictly before first delivered moving pointer event on the marker-aligned movie clock. Exclude 30 design-pixel radius along the entire reported touch path. Require two successive decoded observations above the level inside the first-to-last moving event window. The interval bounds distinguish observation cadence from motion estimation. These are image-domain thresholds, not a human perceptual JND.',zones=summaries)
    output.parent.mkdir(parents=True,exist_ok=True)
    output.write_text(json.dumps(answer,indent=2,allow_nan=False)+'\n')
    print(run.name,[summaries[z]['nominal']['at']['0.7'] for z in ('head','left','right')])

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--run',type=Path,required=True)
    p.add_argument('--report',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--archive',action='store_true',help='Write the exact BOX-downsampled RGB observations to a lossless ordinal MKV beside the report')
    p.add_argument('--compact-archive',type=Path,help='Score a lossless ordinal RGB archive instead of the full original MOV')
    args=p.parse_args()
    measure(args.run,args.report,args.out,args.archive,args.compact_archive)
