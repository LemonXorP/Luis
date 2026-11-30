"""Reapply the archived numerical thresholds, event windows and test tapes to a new render."""
import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
TEMPORAL = HERE.parents[1]/'skeletal-player/benchmark/temporal'
sys.path.insert(0,str(TEMPORAL))
from run import measure_take, score_takes, summarize, verify_captures, digest, GROUPS

POLICY_SHA = 'a05e556f94a0a5a00b821a1c5122a1a192a1a9e529ee5dd33c6f2a69fc1e2ade'

def score(root,out):
    root=root.resolve()
    manifest=json.loads((root/'manifest.json').read_text())
    threshold=TEMPORAL/'results/thresholds.json'
    reference=TEMPORAL/'results/report.json'
    base=json.loads(reference.read_text())
    if digest(threshold)!=POLICY_SHA:
        raise ValueError('The pre-intervention thresholds must match.')
    for name,original in base['codeSha256'].items():
        if digest(TEMPORAL/name)!=original:
            raise ValueError('Baseline scorer/capture changed: '+name)
    verify_captures(root,manifest)
    expected={c['id']:(c['eventsSha256'],c['split']) for c in base['sourceClips']}
    if {c['id']:(c['eventsSha256'],c['split']) for c in manifest['clips']}!=expected:
        raise ValueError('Gesture tapes or splits changed')
    limits=json.loads(threshold.read_text())['byHz']
    with ProcessPoolExecutor(max_workers=3) as pool:
        takes=[x for batch in pool.map(measure_take,[(root,c) for c in manifest['clips']]) for x in batch]
    now=score_takes(takes,limits)
    prior={r['fixture']['id']:r for r in base['runs']}
    if set(prior)!={r['fixture']['id'] for r in now}:raise ValueError('Cases differ')
    table={};changed=[];case_rows=[]
    for split in ('calibration','holdout','audit','final'):
        table[split]={}
        for fps in (30,60):
            rs=[r for r in now if r['split']==split and r['fps']==fps]
            table[split][str(fps)]={g:{'before':summarize([prior[r['fixture']['id']] for r in rs],g),
                                       'after':summarize(rs,g)} for g in GROUPS}
    for r in now:
        f=r['fixture'];a=r['combined'];b=prior[f['id']]['combined']
        row=dict(id=f['id'],positive=f['positive'],before=b['state'],after=a['state'],
                 beforeRatio=b['peakRatio'],afterRatio=a['peakRatio'],afterPeakFeature=a['peakFeature'],
                 afterPeakMs=a['peakMs'],beforeHit=b.get('hit'),afterHit=a.get('hit'),afterDelayMs=a.get('delayMs'))
        case_rows.append(row)
        if row['before']!=row['after'] or row['beforeHit']!=row['afterHit']:changed.append(f['id'])
    report=dict(policySha256=POLICY_SHA,baselineReportSha256=digest(reference),scorerSha256=base['codeSha256'],
                captureManifestSha256=digest(root/'manifest.json'),browser=manifest['browser'],
                candidateSources=manifest['sourcesSha256'],groupResults=table,changedCombinedDecisions=changed,
                count=len(now),frameRows=sum(len(series['time_ms']) for _,series in takes),cases=case_rows)
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--captures',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    a=p.parse_args();score(a.captures,a.out)
