"""Measure the paired clip, then apply the existing frozen image tests to the performance render."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
TEMP = HERE.parent / 'temporal'
sys.path.insert(0, str(TEMP))
from run import digest, measure_take, score_takes, summarize
from metrics import TemporalMetrics, sample, grid, track, transform_points
from decision import assess

ZONES = {'idle': [100, 2300], 'headHold': [2750, 3750], 'leftHold': [5950, 6350],
         'rightHold': [8650, 9050], 'settledAfterRelease': [10800, 11600]}
REGIONS = {'eyes': (192, 234, 390, 314), 'fringe': (208, 65, 347, 245),
           'collar': (229, 384, 339, 415), 'cheeks': (166, 300, 409, 369)}
POLICY = 'a05e556f94a0a5a00b821a1c5122a1a192a1a9e529ee5dd33c6f2a69fc1e2ade'


def write(path, record):
    path.write_text(json.dumps(record, ensure_ascii=False, indent=2, allow_nan=False)+'\n')


def grade(matrix, limits, fps):
    series={k: np.asarray([r[k] for r in matrix]) for k in matrix[0]}
    return {gate:assess(series, limits[str(fps)],gate,fps) for gate in
            ('combined','adjacent_geometry','reference_shape')}


def clean_metrics(cache, manifest, limits):
    neutral = np.asarray(Image.open(TEMP.parents[1]/'reference-skin/neutral.png').convert('RGB'))
    regions = {k:np.s_[y0:y1,x0:x1] for k,(x0,y0,x1,y1) in REGIONS.items()}
    # The entire strip from y=419 to the bottom contains both tips and the complete sill,
    # including a larger locked region than the separate interior annotations.
    fixed = {'tipsAndSill':np.s_[419:475,:], 'farLeft':np.s_[18:405,:42], 'farRight':np.s_[18:405,531:]}
    result={}
    for mode,clip in manifest['show'].items():
        extract=TemporalMetrics(neutral)
        meters={fps:TemporalMetrics(neutral) for fps in (30,60)}
        scores={fps:[] for fps in meters}
        windows={k:{'samples':0,'transitions':0,'changedFrames':0,'peakAdjacentPixelsAtLeast8':{r:0 for r in regions},
                          'peakPixelsFromStartAtLeast8':{r:0 for r in regions}}
                 for k in ZONES}
        window_start={}
        fixed_max={k:0 for k in fixed}
        identity=[]
        previous=None
        critical=[]
        landmarks=[]
        jaw_max={k:0 for k in ('jaw_width_error_iod','chin_error_iod','jaw_shape_nme')}
        star_min=1
        missing_jaw=0
        eyes=[grid(range(x-30,x+31),range(245,304)) for x in (227,351)]
        for i,frame in enumerate(clip['frames']):
            rgb=np.asarray(Image.open(cache/frame['file']).convert('RGB'))
            for k,area in fixed.items():
                n=int(np.any(rgb[area]!=neutral[area],axis=2).sum())
                fixed_max[k]=max(n,fixed_max[k])
            features=extract.extract(rgb,frame['skull'])
            for fps,m in meters.items():
                if i%(60//fps)==0:scores[fps].append(m.push_features(frame['tMs'],features))
            skull=frame['skull']
            head_star=transform_points(extract.centers,skull)[2]
            _,star_ncc=track(rgb,head_star,extract.templates[2],8)
            star_min=min(star_min,star_ncc)
            if features['valid'].all():
                for k in jaw_max:jaw_max[k]=max(jaw_max[k],scores[60][-1][k])
            else:missing_jaw+=1
            # Green iris area and its horizontal centroid, measured in skull-local coordinates.
            # Keep both occluded-eye samples and open-eye samples in the output.
            eyes_now=[]
            for xy in eyes:
                patch=sample(rgb,xy,skull)
                red,green,blue=np.moveaxis(patch,-1,0)
                green_iris=(green>red+4)&(green>blue+25)&(green>50)
                x=xy[0][green_iris]
                eyes_now.append(dict(area=int(x.size),x=round(float(x.mean()),3) if x.size else None))
            landmarks.append(eyes_now)
            quality=features['quality']
            identity.append(float(quality))
            if quality < .65:critical.append(i)
            for name,(lo,hi) in ZONES.items():
                if not lo<=frame['tMs']<=hi:continue
                w=windows[name]
                w['samples']+=1
                if w['samples']==1:
                    window_start[name]=rgb
                    continue
                w['transitions']+=1
                w['changedFrames']+=int(not np.array_equal(previous,rgb))
                for r,area in regions.items():
                    delta=np.abs(rgb[area].astype(np.int16)-previous[area])
                    n=int(np.count_nonzero(np.max(delta,axis=2)>=8))
                    w['peakAdjacentPixelsAtLeast8'][r]=max(w['peakAdjacentPixelsAtLeast8'][r],n)
                    from_start=np.abs(rgb[area].astype(np.int16)-window_start[name][area])
                    n=int(np.count_nonzero(np.max(from_start,axis=2)>=8))
                    w['peakPixelsFromStartAtLeast8'][r]=max(w['peakPixelsFromStartAtLeast8'][r],n)
            previous=rgb
        result[mode]={'samples':len(clip['frames']), 'windows':windows, 'fixedRegionChangedPixelsPeak':fixed_max,
                      'frozenCleanShow':{str(fps):grade(rows,limits,fps) for fps,rows in scores.items()},
                      'minThreeAnchorCorrelation':round(min(identity),5),
                      'framesBelowFrozenAnchorCorrelation065':critical,'starMinimumPatchNCC':round(float(star_min),5),
                      'jawPeakRegardlessOfIrisVisibility':{k:round(v,6) for k,v in jaw_max.items()},
                      'framesMissingJawEdge':missing_jaw,
                      'registeredIrisPixelSamples':{str(i):landmarks[i] for i in
                            (0,87,91,92,102,207,359,385,539,553,650)}}
    result['sourceAssets'] = manifest['sourcesSha256']
    result['timing']='Controlled 60 samples/s; the 30 Hz show selects common timestamps. Device presentation is measured separately.'
    result['coordinates']={'regionsXYXY':REGIONS,'stableWindowsMs':ZONES,
                           'fixedXYXY':{'tipsAndSill':[0,419,570,475],'farLeft':[0,18,42,405],'farRight':[531,18,570,405]}}
    result['showTapeSha256']=manifest['show']['off']['eventsSha256']
    assert result['showTapeSha256']==manifest['show']['on']['eventsSha256']
    return result


def frozen(cache, manifest, limits):
    base=json.loads((TEMP/'results/report.json').read_bytes())
    for src,expected in base['codeSha256'].items():
        if digest(TEMP/src)!=expected:raise ValueError('Frozen upstream code changed: '+src)
    if manifest['tapeCaptureScriptSha256']!=digest(TEMP/'capture.mjs'):
        raise ValueError('Fixture extraction used an unexpected baseline capture script')
    if digest(HERE/'capture.mjs')!=manifest['captureScriptSha256']:
        raise ValueError('VTuber sampling code changed after capture')
    expected={c['id']:(c['eventsSha256'],c['split'],c['common30HzVerified']) for c in base['sourceClips']}
    current={c['id']:(c['eventsSha256'],c['split'],c['common30HzVerified']) for c in manifest['clips']}
    if expected!=current:raise ValueError('Input tapes, independent 30 Hz sampling or splits differ')
    all_pixels={f['file']:f['rgbaSha256'] for c in manifest['clips'] for f in c['frames']}
    for name,original in all_pixels.items():
        with Image.open(cache/name) as im:
            if im.size!=(570,475) or hashlib.sha256(im.convert('RGBA').tobytes()).hexdigest()!=original:
                raise ValueError('Capture RGBA mismatch: '+name)
    with ProcessPoolExecutor(max_workers=3) as pool:
        takes=[one for sub in pool.map(measure_take,[(cache,c) for c in manifest['clips']]) for one in sub]
    runs=score_takes(takes,limits); prior={c['fixture']['id']:c for c in base['runs']}
    if set(prior)!={c['fixture']['id'] for c in runs}:raise ValueError('Scored cases differ')
    differences=[];rowdata=[]
    for r in runs:
        f=r['fixture']; now=r['combined']; old=prior[f['id']]['combined']
        rowdata.append({'case':f['id'],'expectedPositive':f['positive'],'state':now['state'],'hit':now.get('hit'),
                        'earlyAlarm':now.get('earlyAlarm'),'peakRatio':now['peakRatio'],'feature':now['peakFeature']})
        if (now['state'],now.get('hit'),now.get('earlyAlarm'))!=(old['state'],old.get('hit'),old.get('earlyAlarm')):
            differences.append(f['id'])
    return {'cases':len(runs),'frameRows':sum(len(t['time_ms']) for _,t in takes),
            'uniqueLosslessFrames':len(all_pixels),'frozenThresholdSha256':POLICY,'scorerHashes':base['codeSha256'],
            'samplingAdapterSha256':manifest['captureScriptSha256'],'manifestSha256':digest(cache/'manifest.json'),
            'browser':manifest['browser'],'backend':manifest['backend'],'sourceHashes':manifest['sourcesSha256'],
            'groupResults':{s:{str(fps):summarize([r for r in runs if r['split']==s and r['fps']==fps],'combined')
                               for fps in (30,60)} for s in ('calibration','holdout','audit','final')},
            'changedDecisionsOrEarlyAlarms':differences,'results':rowdata}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cache',type=Path)
    parser.add_argument('--only',choices=['show','eight'])
    args=parser.parse_args()
    manifest=json.loads((args.cache/'manifest.json').read_bytes())
    thresholds=TEMP/'results/thresholds.json'
    if digest(thresholds)!=POLICY:raise ValueError('Frozen numerical policy differs')
    limits=json.loads(thresholds.read_bytes())['byHz']
    if args.only!='eight':write(HERE/'report.json',clean_metrics(args.cache,manifest,limits))
    if args.only!='show':write(HERE/'frozen.json',frozen(args.cache,manifest,limits))
