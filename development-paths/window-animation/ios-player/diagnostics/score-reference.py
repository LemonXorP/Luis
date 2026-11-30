"""Compare the native event stream under an ideal clock with its submitted press samples."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
TEMPORAL = HERE.parents[1]/'skeletal-player/benchmark/temporal'
sys.path.insert(0,str(TEMPORAL))
from decision import assess
from metrics import TemporalMetrics


def first_half(rows, key):
    for earlier,later in zip(rows,rows[1:]):
        a,b=key(earlier),key(later)
        if a<.5<=b:
            fraction=(.5-a)/(b-a)
            return round(earlier['relativeMs']+(later['relativeMs']-earlier['relativeMs'])*fraction,2)
    return None


def summarize(src, trace_path):
    trace_bytes=trace_path.read_bytes()
    trace=json.loads(trace_bytes)
    m=json.loads((src/'manifest.json').read_text())
    assert m['traceSha256']==hashlib.sha256(trace_bytes).hexdigest()
    neutral=np.asarray(Image.open(TEMPORAL.parents[1]/'reference-skin/neutral.png').convert('RGB'))
    limits=json.loads((TEMPORAL/'results/thresholds.json').read_text())['byHz']
    extract=TemporalMetrics(neutral)
    cache={}
    result={'traceSha256':m['traceSha256'],'inputBackend':trace.get('backend','canvas2d'),
            'referenceGitOrWorking':m['renderer'],'referenceSourcesSha256':m['sourceSha256'],'browser':m['browser'],'strokes':{}}
    for clip in m['clips']:
        zone=clip['zone']
        fs=clip['frames'];down=clip['originMs']
        # Pressure and body values in the first 400 ms are the stationary contact onset.
        onset=[r for r in fs if r['relativeMs']<=400]
        settle=onset[-1]['dynamics']['body'][zone]
        axis='y' if zone=='head' else 'x'
        observed=[f for f in trace['frames'] if f.get('zone')==zone and down-2<=f['rafMs']<=down+180]
        intermediate=[f for f in observed if .05<=f['dynamics']['pressure'][zone]<=.95]
        meaningful=[f for f in observed if f['dynamics']['pressure'][zone]>=.05]
        stroke={'inputEventCount':clip['inputEvents'],
                'idealLocalHalfMs':first_half(onset,lambda r:r['dynamics']['pressure'][zone]),
                'idealBodyHalfMs':first_half(onset,lambda r:r['dynamics']['body'][zone][axis]/settle[axis]),
                'actualSubmittedPressIntermediate05to95Count':len(intermediate),
                'actualJsDownToFirstPressure05DrawReturnMs':round(meaningful[0]['drawEndMs']-down,3) if meaningful else None,
                'actualFirstPressureAtLeast05Value':round(meaningful[0]['dynamics']['pressure'][zone],4) if meaningful else None,
                'actualEarlySubmittedPressure':[{'dtDrawEndMs':round(f['drawEndMs']-down,2),'p':round(f['dynamics']['pressure'][zone],4)} for f in observed],
                'idealClocks':{}}
        if zone=='head':
            fringeEnd=onset[-1]['offsets']['fringe']['y']
            stroke['idealFringeHalfMs']=first_half(onset,lambda r:r['offsets']['fringe']['y']/fringeEnd)
        for fps in (30,60):
            # At 30 Hz also retain the 16.67 ms shifted sampling grid. All use
            # the same event stream, parent clock, renderer and numerical limits.
            grids=[]
            for phase_frame in range(60//fps):
                registrations={}
                for mode in ('pixelOnly','rigMatrix'):
                    meter=TemporalMetrics(neutral)
                    rows=[]
                    for f in fs[phase_frame::60//fps]:
                        affine=f['skull'] if mode=='rigMatrix' else None
                        key=(f['image'],tuple(affine) if affine is not None else None)
                        if key not in cache:
                            with Image.open(src/f['image']) as im:
                                cache[key]=extract.extract(np.asarray(im.convert('RGB')),affine)
                        rows.append(meter.push_features(f['relativeMs'],cache[key]))
                    series={k:np.array([r[k] for r in rows]) for k in rows[0]}
                    registrations[mode]={g:assess(series,limits[str(fps)],g,fps) for g in
                                         ('combined','adjacent_geometry','reference_shape')}
                grids.append({'phaseMs':phase_frame*1000/60,'registration':registrations})
            stroke['idealClocks'][str(fps)]=grids
        result['strokes'][zone]=stroke
    return result


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for k in ('reference','trace','out'):p.add_argument('--'+k,type=Path,required=True)
    a=p.parse_args()
    out=summarize(a.reference,a.trace)
    a.out.parent.mkdir(parents=True,exist_ok=True)
    a.out.write_text(json.dumps(out,indent=2,allow_nan=False)+'\n')
