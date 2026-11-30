"""Read the early touch response from the archived production parameters and draw clock."""
import argparse
import json
import statistics
import zipfile
from pathlib import Path

ZONES=('head','left','right')

def measure(trace):
    strokes=[]
    for e in trace['dispatches']:
        if e['type']=='down':
            strokes.append([e])
        else:
            strokes[-1].append(e)
    out={}
    for zone,events in zip(ZONES,strokes,strict=True):
        down=events[0];t=down['tMs']
        moving=next(e['tMs'] for e in events[1:] if e['type']=='move' and
                    (abs(e['x']-down['x'])+abs(e['y']-down['y']))>.01)
        active=[f for f in trace['frames'] if f['zone']==zone and f['phase']=='press' and
                f['drawEndMs']>=t and f['rafMs']<moving]
        visible=[f for f in active if f['dynamics']['pressure'][zone]>=.05]
        if not visible:raise ValueError('No observed contact response for '+zone)
        early=[f for f in active if .05<=f['dynamics']['pressure'][zone]<=.95]
        last=max(f['drawEndMs'] for f in active if f['changed'])
        out[zone]=dict(firstLocal05DrawMs=round(visible[0]['drawEndMs']-t,2),
            firstLocal05Value=round(visible[0]['dynamics']['pressure'][zone],4),
            intermediateLocal05to95Paints=len(early),
            stableHoldBeforeMoveMs=round(max(0,moving-last),2),
            pressToFirstPositionChangeMs=round(moving-t,2))
    return out


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--traces',type=Path,required=True,help='ZIP written by archive_timings.py')
    p.add_argument('--out',type=Path,required=True)
    a=p.parse_args()
    groups={}
    with zipfile.ZipFile(a.traces) as z:
        for row in json.loads(z.read('index.json'))['runs']:
            name=row['name'];trace=json.loads(z.read(name+'/trace.json'))
            groups[name]=measure(trace)
    stats={}
    for arm in ('before','after'):
        runs=[g for n,g in groups.items() if n.startswith(arm+'-light-') and not 'long' in n]
        if not runs:continue
        stats[arm]={zone:{k:{'median':round(statistics.median(g[zone][k] for g in runs),4),
                             'range':[min(g[zone][k] for g in runs),max(g[zone][k] for g in runs)]}
                          for k in runs[0][zone]} for zone in ZONES}
    a.out.write_text(json.dumps({'method':'Times are JS model dispatch to draw() return; the recorded pressure is the commanded expression response, not a physical touch-force measurement. Count rendered press samples with 5–95% of the local target; last active pose to first moving coordinate measures the quiet hold.',
        'summary':stats,'runs':groups},indent=2)+'\n')
