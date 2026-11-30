"""Measure eye corner spacing and iris visibility on production pixels in the two renders."""
import argparse
import json
from pathlib import Path
import sys
import numpy as np
from PIL import Image

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'temporal'))
from metrics import grid, sample, texture, track, transform_points
from fixtures import apply_case

SITES={'outerLeft':(173,267,5),'innerLeft':(257,270,4),'innerRight':(320,270,4),
       'outerRight':(401,267,5),'star':(414,179,10)}
EYES=[grid(range(x-29,x+30),range(245,304)) for x in (227,351)]


def templates(neutral):
    result={}
    for name,(x,y,r) in SITES.items():
        t=texture(neutral[y-r:y+r+1,x-r:x+r+1]);t-=t.mean()
        result[name]=(np.array([[x,y]]),t/np.linalg.norm(t))
    return result


def measure(rgb, skull, refs):
    sites={}
    for name,(site,t) in refs.items():
        expected=transform_points(site,skull)[0]
        p,ncc=track(rgb,expected,t,12)
        sites[name]={'position':p,'ncc':ncc,'fromSkull':float(np.linalg.norm(p-expected))}
    iris=[]
    for xy in EYES:
        red,green,blue=np.moveaxis(sample(rgb,xy,skull),-1,0)
        mask=(green>red+4)&(green>blue+25)&(green>50)
        iris.append(dict(area=int(mask.sum()),x=float(xy[0][mask].mean()) if mask.any() else None,
                         y=float(xy[1][mask].mean()) if mask.any() else None))
    def distance(a,b):return float(np.linalg.norm(sites[a]['position']-sites[b]['position']))
    return dict(sites=sites,innerWidth=distance('innerLeft','innerRight') if 'innerLeft' in sites else None,
                outerWidth=distance('outerLeft','outerRight'),iris=iris)


def run(cache):
    show=json.loads((cache/'manifest.json').read_bytes())['show']
    neutral=np.asarray(Image.open(HERE.parents[1]/'reference-skin/neutral.png').convert('RGB'))
    refs=templates(neutral)
    reference=measure(neutral,[1,0,0,1,0,0],refs)
    rows={}
    for mode,clip in show.items():
        rows[mode]=[measure(np.asarray(Image.open(cache/f['file']).convert('RGB')),f['skull'],refs)
                    for f in clip['frames']]
    out=dict(templateSitesXYRadius=SITES,irisColor='skull-registered green > red+4, green > blue+25, green > 50',
             units='design pixels',frames=len(rows['on']))
    for mode,samples in rows.items():
        out[mode]=dict(sites={k:{
            'minNCC':round(min(r['sites'][k]['ncc'] for r in samples),5),
            'framesBelowNCC065':sum(r['sites'][k]['ncc']<.65 for r in samples),
            'maxResidualFromSkullPx':round(max(r['sites'][k]['fromSkull'] for r in samples),3)}
                               for k in SITES},
                        maxWidthChangeFromNeutral={k:round(max(abs(r[k]-reference[k]) for r in samples),3)
                                                   for k in ['innerWidth','outerWidth']})
    out['onMinusOffSameTime']={k:round(max(abs(b[k]-a[k]) for a,b in zip(rows['off'],rows['on'])),3)
                               for k in ['innerWidth','outerWidth']}
    spacing=[]; blinks=[]; active=None
    for idx,(baseline,candidate) in enumerate(zip(rows['off'],rows['on'])):
        off,on=baseline['iris'],candidate['iris']
        fractions=[b['area']/a['area'] for a,b in zip(off,on)]
        if min(fractions)>=.85:
            delta=[b['x']-a['x'] for a,b in zip(off,on)]
            spacing.append(abs(delta[1]-delta[0]))
        if max(fractions)<.1 and active is None:
            active={'firstClosedFrame':idx,'firstClosedMs':round(show['on']['frames'][idx]['tMs'],2),
                    'minAreaAsFractionOfOff':min(fractions)}
        elif active is not None:
            active['minAreaAsFractionOfOff']=min(active['minAreaAsFractionOfOff'],min(fractions))
            if min(fractions)>=.95:
                active['bothAt95pctFrame']=idx;active['bothAt95pctMs']=round(show['on']['frames'][idx]['tMs'],2)
                blinks.append(active);active=None
    out['openIris']={'eligibility':'both eyes retain >=85% of corresponding OFF visible iris area',
                     'eligibleFrames':len(spacing),'peakDisconjugacyPx':round(max(spacing),3),
                     'p95DisconjugacyPx':round(float(np.quantile(spacing,.95)),3)}
    out['twoEyeClosures']=blinks
    out['checkpoints']={i:{'tMs':round(show['on']['frames'][i]['tMs'],2),
                           'iris':{k:rows[k][i]['iris'] for k in rows}} for i in [0,91,102,207,359,539,650]}
    # Check the same observational anchors against known deformations, including
    # an occluded iris. Results are signed measurements, not a new release policy.
    challenges=[]
    for i in (62,91):
        f=show['on']['frames'][i];rgb=np.asarray(Image.open(cache/f['file']).convert('RGB'))
        for strength in (2,5,9):
            for direction in (-1,1):
                case=dict(kind='eye_spacing',amplitude=strength,fps=60,direction=direction,
                          startFrame=0,endFrameExclusive=200)
                modified=apply_case(rgb,case,1000)
                perturbed=measure(modified,f['skull'],refs); original=rows['on'][i]
                challenges.append(dict(frame=i,amplitude=strength,direction=direction,
                    innerCornerDistanceChangePx=round(perturbed['innerWidth']-original['innerWidth'],3),
                    outerCornerDistanceChangePx=round(perturbed['outerWidth']-original['outerWidth'],3),
                    worstNCC=round(min(perturbed['sites'][k]['ncc'] for k in SITES),4)))
    out['knownEyeSpacingFaults']=challenges
    return out


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('cache',type=Path)
    (HERE/'identity.json').write_text(json.dumps(run(p.parse_args().cache),indent=2,allow_nan=False)+'\n')
