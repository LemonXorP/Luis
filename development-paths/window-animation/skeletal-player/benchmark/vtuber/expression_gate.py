"""Transfer the frozen geometric budgets to eye sockets and observable iris spacing; keep the original report."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'temporal'))
import run as original
from metrics import TemporalMetrics, IOD, IDENTITY, image_rgb, transform_points
from scipy.ndimage import map_coordinates
from identity import measure, templates
from score import POLICY, write

class ExpressionMetrics(TemporalMetrics):
    def __init__(self,neutral):
        self.socket_refs=templates(neutral)
        self.socket_refs={k:t for k,t in self.socket_refs.items() if k in ('outerLeft','outerRight','star')}
        self.neutral_green=measure(neutral,IDENTITY,templates(neutral))
        super().__init__(neutral)

    def extract(self,rgb,skull=None):
        # These captures include exact skull matrices; no claim of transfer to uninstrumented videos.
        if skull is None:raise ValueError('Supply the measured skull transform')
        features=super().extract(rgb,skull)
        result=measure(image_rgb(rgb),skull,self.socket_refs)
        ref=self.neutral_green
        socket=(result['outerWidth']-ref['outerWidth'])/IOD
        gaze=0
        eligible=all(b['area']>=.85*a['area'] for a,b in zip(ref['iris'],result['iris']))
        if eligible:
            dx=[b['x']-a['x'] for a,b in zip(ref['iris'],result['iris'])]
            gaze=(dx[1]-dx[0])/IOD
        features.update(spacing=1+max(abs(socket),abs(gaze)),
                        quality=min(v['ncc'] for v in result['sites'].values()),
                        pose_error=max(v['fromSkull'] for v in result['sites'].values())/IOD)
        return features


def job(args):
    original.TemporalMetrics=ExpressionMetrics
    return original.measure_take(args)


def iris_challenge(cache,manifest,limit):
    # Split the eyes inside two 76x82 rectangles. Both dark outer lash tips and
    # the accessory are outside them. The warp eases to zero at each rectangle.
    ref=np.asarray(Image.open(HERE.parents[1]/'reference-skin/neutral.png').convert('RGB'))
    observer=ExpressionMetrics(ref)
    examples=[]
    for i in (62,91,359):
        f=manifest['show']['on']['frames'][i]
        rgb=np.asarray(Image.open(cache/f['file']).convert('RGB'))
        skull=f['skull']
        observations=measure(rgb,skull,observer.socket_refs)
        eligible=all(x['area']>=.85*y['area'] for x,y in zip(observations['iris'],observer.neutral_green['iris']))
        for amplitude in (0,1.5,3,6):
            for sign in ((1,) if amplitude==0 else (-1,1)):
                changed=rgb.copy()
                if eligible and amplitude:
                    for side,center in enumerate((227,351)):
                        cx,cy=transform_points(np.array([[center,274]]),skull)[0]
                        l,r=int(cx)-38,int(cx)+38
                        t,b=int(cy)-41,int(cy)+41
                        yy,xx=np.mgrid[t:b,l:r]
                        wx=np.clip((38-abs(xx-cx))/13,0,1); wy=np.clip((41-abs(yy-cy))/13,0,1)
                        weight=wx*wx*(3-2*wx)*wy*wy*(3-2*wy)
                        dx=(1 if side==0 else -1)*amplitude*sign*weight
                        for channel in range(3):
                            changed[t:b,l:r,channel]=map_coordinates(rgb[:,:,channel],[yy,xx+dx],order=1)
                feats=observer.extract(changed,skull)
                ratio=abs(feats['spacing']-observer.reference['spacing'])/limit
                examples.append(dict(frame=i,tMs=round(f['tMs'],2),warpPerEyePx=amplitude,sign=sign,
                    irisObservable=eligible,changedPixels=int(np.any(changed!=rgb,axis=2).sum()),widthRatio=round(ratio,3),
                    exceedsFrozenWidthBudget=bool(ratio>1) if eligible else None))
    return examples


def check(cache):
    manifest=json.loads((cache/'manifest.json').read_text())
    thresholds=HERE.parent/'temporal/results/thresholds.json'
    if original.digest(thresholds)!=POLICY:raise ValueError('Frozen limits differ')
    locked=json.loads((HERE/'frozen.json').read_text())
    if locked['manifestSha256']!=original.digest(cache/'manifest.json'):raise ValueError('Verify this capture with score.py first')
    limits=json.loads(thresholds.read_text())['byHz']
    with ProcessPoolExecutor(max_workers=3) as pool:
        takes=[t for batch in pool.map(job,[(cache,c) for c in manifest['clips']]) for t in batch]
    runs=original.score_takes(takes,limits)
    groups={s:{str(fps):original.summarize([r for r in runs if r['split']==s and r['fps']==fps],'combined')
                            for fps in (30,60)} for s in ('calibration','holdout','audit','final')}
    return dict(policySha256=POLICY,manifestSha256=locked['manifestSha256'],
                changedObservation='Known skull, confidence and residual from bilateral outer lash tips + star; width from outer tips and bilateral green-iris centroid when both retain >=85% neutral area. Width changes divided by original 124px IOD. Closed irises are unobservable. Jaw and silhouette unchanged.',
                groupResults=groups,caseCount=len(runs),frameRows=locked['frameRows'],
                irisOnlyChallenge=iris_challenge(cache,manifest,limits['60']['eye_spacing_error_iod']),
                cases=[{'case':r['fixture']['id'],'state':r['combined']['state'],'hit':r['combined'].get('hit'),
                        'earlyAlarm':r['combined'].get('earlyAlarm'),'peak':r['combined']['peakFeature'],
                        'peakRatio':r['combined']['peakRatio']} for r in runs])


if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('cache',type=Path)
    write(HERE/'expression-gate.json',check(ap.parse_args().cache))
