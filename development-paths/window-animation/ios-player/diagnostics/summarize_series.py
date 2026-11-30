"""Pool independent native-screen observation windows without bridging separate gestures."""
import argparse
import json
from pathlib import Path

import numpy as np
from paired_analysis import HERE, interval_stats


def pooled(windows):
    duration=sum(w['durationMs'] for w in windows)
    count=sum(w['updates'] for w in windows)
    gaps=np.concatenate([np.diff(w['updatePtsMs']) for w in windows])
    edges=np.concatenate([np.diff([w['startVideoMs'],*w['updatePtsMs'],w['endVideoMs']]) for w in windows])
    return dict(windows=len(windows),durationMs=round(duration,3),updates=count,
        updatesPerSecond=round(count*1000/duration,3),intervalMs=interval_stats(gaps),
        gapsWithWindowEdges=interval_stats(edges),
        firstWaitMs=[w['firstWaitMs'] for w in windows],lastHoldMs=[w['lastHoldMs'] for w in windows],
        visibleRgbCountsAndRates={
            limit:dict(count=sum(w['decodedAppearance'][limit]['updates'] for w in windows),
                       perSecond=round(sum(w['decodedAppearance'][limit]['updates'] for w in windows)*1000/duration,3))
            for limit in (str(x) for x in (.1,.35,.7))})


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runs',type=Path,default=HERE/'results/series')
    parser.add_argument('--out',type=Path,default=HERE/'results/series-alignment.json')
    a=parser.parse_args()
    output={}
    for side in ['before','after']:
        for kind,patterns in [('short',[f'{side}-light-{i}.json' for i in (1,2,3)]),('long',[f'{side}-long-light.json'])]:
            runs=[json.loads((a.runs/p).read_text()) for p in patterns]
            groups={}
            for zone in ['head','left','right','all']:
                ss=[s for r in runs for z,s in r['zones'].items() if zone=='all' or zone==z]
                obs=[s['independentVideoWindow'] for s in ss]
                now=pooled(obs)
                # Per-run origin uncertainty is shared by the gestures in that
                # run; these two common-shift scenarios are not confidence intervals.
                now['windowRateSensEarlier']=pooled([s['videoWindowTimingSensitivity']['earlier'] for s in ss])['updatesPerSecond']
                now['windowRateSensLater']=pooled([s['videoWindowTimingSensitivity']['later'] for s in ss])['updatesPerSecond']
                now['runsWith30HzAlert']=sum(s['videoOn30HzGrid']['groups']['combined']['state']=='alert' for s in ss)
                now['windowsWithReferenceShape30HzAlert']=sum(s['videoOn30HzGrid']['groups']['reference_shape']['state']=='alert' for s in ss)
                now['max30HzRatio']=max(s['videoOn30HzGrid']['groups']['combined']['peakRatio'] for s in ss)
                groups[zone]=now
            output[f'{side}-{kind}']=dict(runFiles=patterns,gestures=groups)
    result=dict(schema='luis.simulator.independent-window.v1',
        clock='Start/end are first/last nonstationary pointermove callbacks converted from web to MOV PTS by median (first seen marker ID PTS - endMs). Count state transitions in the half-open MOV interval against the last observed state before its start. Light recordings use distinct canvas source IDs. P95/longest intervals do not bridge windows. The source rate is confirmed separately by hash-bearing raw Canvas samples on the short gesture.',
        sequence=['after-light-1','before-light-1','before-light-2','after-light-2','after-light-3','before-light-3','before-long-light','after-long-light'],
        independentCounts=output)
    a.out.write_text(json.dumps(result,indent=2,allow_nan=False)+'\n')
    for key,d in output.items():
        print(key,[(z,d['gestures'][z]['updatesPerSecond'],d['gestures'][z]['intervalMs']['p95'],
                    d['gestures'][z]['intervalMs']['max'],d['gestures'][z]['runsWith30HzAlert'])
                   for z in ['head','left','right','all']])

if __name__=='__main__':
    main()
