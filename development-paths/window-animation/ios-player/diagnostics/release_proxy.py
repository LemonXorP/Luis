"""Evaluate fixed normalized return curves on recorded paint selections, without rendering."""
import argparse
import bisect
import csv
import gzip
import json
import math
import statistics
from pathlib import Path

HERE=Path(__file__).resolve().parent
DURATION=180.
BIASES={'local':.42,'body':0.,'fringe':-.32}
CURVES=('production','ramp20','ramp25')


def residual(elapsed, bias, shape):
    u=max(0.,min(1.,elapsed/DURATION))
    w=u+bias*u*(1-u)
    if shape=='production':
        traveled=w**3*(10-15*w+6*w*w)
    else:
        a={'ramp20':.20,'ramp25':.25}[shape]
        if w<a:
            traveled=.5*w*w/(a*(1-a))
        elif w<=1-a:
            traveled=(w-a*.5)/(1-a)
        else:
            traveled=1-(1-w)**2/(2*a*(1-a))
    return 1-traveled


def quantile(a,f):
    a=sorted(a); i=(len(a)-1)*f; j=int(i)
    return a[j]+(a[min(j+1,len(a)-1)]-a[j])*(i-j)


def extrema(values):
    v=[30*(b-a) for a,b in zip(values,values[1:])]
    return dict(peakSpeed=round(max(map(abs,v)),6),
                peakAcceleration=round(max(abs(30*(b-a)) for a,b in zip(v,v[1:])),6))


def trial(run, display):
    tr=json.loads((run/'trace.json').read_text());byid={f['id']:f for f in tr['frames']}
    with gzip.open(display,'rt') as fp: screen=list(csv.DictReader(fp))
    # simctl iOS 26.3 in this experiment records 1/600 s ticks. Round
    # the published CSV decimal to that tick before FFmpeg-style nearest rounding.
    ticks=[(round(float(s['sourcePtsMs'])*.6)+10)//20 for s in screen]
    selected=[screen[bisect.bisect_right(ticks,i)-1] for i in range(ticks[0],ticks[-1]+1)]
    ups=[d for d in tr['dispatches'] if d['type']=='up']
    result=[]
    for z,up in zip(('head','left','right'),ups):
        release=up['tMs']
        ids=[f['id'] for f in tr['frames'] if f['zone']==z and f['phase']=='release']
        pivot=next(i for i,r in enumerate(selected) if int(r['paintId'])>=ids[0])
        last=next((i for i,r in enumerate(selected[pivot:],pivot) if int(r['paintId'])>ids[-1]),len(selected)-1)
        rows=selected[max(0,pivot-3):last+4]
        elapsed=[byid[int(r['paintId'])]['rafMs']-release for r in rows]
        # Some last idle/source states survive as the final marker in the movie.
        # Pad with exact neutral after its real terminal return.
        elapsed.extend([max(DURATION,x) for x in [elapsed[-1]+100,elapsed[-1]+200]])
        # Validate the production proxy against recorded numerical controller
        # output at all available source draw timestamps, without fitting gates.
        prior=byid[ids[0]-1]
        oracle={}
        for k,fn in [('local',lambda f:f['dynamics']['pressure'][z]),
                     ('body',lambda f:f['dynamics']['body'][z]['x']),
                     ('fringe',lambda f:f['offsets']['fringe']['x'])]:
            start=fn(prior)
            if abs(start)<1e-5 or (k=='fringe' and z!='head'):continue
            diffs=[abs(fn(byid[i])/start-residual(byid[i]['rafMs']-release,BIASES[k],'production')) for i in ids]
            oracle[k]=round(max(diffs),6)
        groups={g:{c:extrema([residual(t,bias,c) for t in elapsed]) for c in CURVES}
                for g,bias in BIASES.items() if g!='fringe' or z=='head'}
        result.append(dict(run=run.name,zone=z,cfrPaintIds=[int(r['paintId']) for r in rows],
            retainedRenderMsAfterUp=[round(x,3) for x in elapsed[:-2]],productionVsObservedMaxFraction=oracle,groups=groups))
    return result


def summarize(rows):
    answer={}
    for group in BIASES:
        rr=[r for r in rows if group in r['groups']]
        for shape in CURVES[1:]:
            entry={}
            for metric in ['peakSpeed','peakAcceleration']:
                ratios=[r['groups'][group][shape][metric]/r['groups'][group]['production'][metric] for r in rr]
                worst=max(range(len(ratios)),key=ratios.__getitem__)
                entry[metric]=dict(n=len(rr),decreased=sum(x<1-1e-6 for x in ratios),
                    increased=sum(x>1+1e-6 for x in ratios),medianRatio=round(statistics.median(ratios),5),
                    p95Ratio=round(quantile(ratios,.95),5),worstRatio=round(ratios[worst],5),
                    worst=[rr[worst]['run'],rr[worst]['zone']])
            answer.setdefault(group,{})[shape]=entry
    return answer


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--traces',type=Path,required=True,help='Prefix containing the eight final series capture directories')
    p.add_argument('--scores',type=Path,default=HERE/'results/final/series')
    p.add_argument('--out',type=Path,default=HERE/'results/experiments/release-proxy.json')
    args=p.parse_args(); rows=[]
    for report in sorted(args.scores.glob('*.json')):
        rows.extend(trial(args.traces/report.stem,args.scores/(report.stem+'-display.csv.gz')))
    active=[r for r in rows if r['run'].startswith('after-')]
    data=dict(schema='luis.release-clock-design-proxy.v1',durationMs=DURATION,bias=BIASES,
        units='one full initial-to-neutral channel travel; speed travel/s; acceleration travel/s²',
        scope='Offline prospective channel surrogate on the real camera selections. Each gesture was held before release; no launch-velocity carry is modeled. Same start, endpoint, duration, and per-channel bias. No image generation, skeleton change, geometry threshold, naturalness score, or deployment.',
        all=summarize(rows),after=summarize(active),runs=rows)
    args.out.parent.mkdir(exist_ok=True,parents=True)
    args.out.write_text(json.dumps(data,indent=2,allow_nan=False)+'\n')
    for g,v in data['after'].items():print(g,v)
    print('maxProductionError',max(x for r in rows for x in r['productionVsObservedMaxFraction'].values()))
