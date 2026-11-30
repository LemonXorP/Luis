"""Join individual WKWebView paint records to actually encoded simctl frames."""
import argparse
import csv
import gzip
import hashlib
import io
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from historic_alignment import HERE, IOS, TEMPORAL, probe, sha
from metrics import TemporalMetrics, ROIS
from decision import GROUPS, assess, observed


def rgb_movie(movie,vf,w,h,channels):
    # Read each decoded frame once, in original order. DTS for the raw pipe is
    # irrelevant; geometry is scored with ffprobe's original presentation PTS.
    mode='gray' if channels==1 else 'rgb24'
    raw=subprocess.check_output(['ffmpeg','-v','error','-i',str(movie),'-vf',vf+',setpts=N/(60*TB)',
        '-pix_fmt',mode,'-fps_mode','passthrough','-enc_time_base','1:60000','-f','rawvideo','-'])
    return np.frombuffer(raw,np.uint8).reshape(-1,h,w,channels)


def marker_ids(movie, trace):
    s=trace['nativeScale']
    ox,oy,*_=trace['nativeViewport']
    x,y,w,h=trace['marker']['rect']
    # Crop in physical RGB rather than on a subsampled chroma grid.
    x,y,w,h=round((ox+x)*s),round((oy+y)*s),round(w*s),round(h*s)
    chip=rgb_movie(movie,f'format=gray,crop={w}:{h}:{x}:{y}:exact=1',w,h,1)[...,0]
    cw=w//18
    values=chip[:,h//4:-h//4].reshape(len(chip),h-h//2,18,cw)[:,:,:,cw//4:-cw//4].mean(axis=(1,3))
    bits=values>128
    check=((values<65)|(values>190)).all(axis=1) & (bits[:,:4]==[1,0,1,0]).all(axis=1)
    payload=bits[:,4:16]
    check &= (payload.sum(axis=1)%2==bits[:,16]) & bits[:,17]
    ids=np.where(check,payload @ (2**np.arange(12)),0)
    return ids


def art_rect(trace):
    # The recorded visible source inside #character is (24,15,537,415).
    # Include actual safe-area origin and independent CSS x/y scale.
    x,y,w,h=trace['viewport']['character']
    ox,oy,*_=trace['nativeViewport']
    scale=trace['nativeScale']
    bounds=[(ox+x+w*24/570)*scale,(oy+y+h*15/475)*scale,
            (ox+x+w*561/570)*scale,(oy+y+h*430/475)*scale]
    l,t,r,b=map(round,bounds)
    return l,t,r-l,b-t


def interval_stats(values):
    a=np.asarray(values,dtype=float)
    if not len(a): return dict(count=0)
    return dict(count=len(a),median=round(float(np.median(a)),3),p95=round(float(np.percentile(a,95)),3),
                max=round(float(a.max()),3),over25=int((a>25).sum()),over33_4=int((a>33.4).sum()),
                over50=int((a>50).sum()))


def cadence(stamps,window_ms):
    a=np.asarray(stamps)
    return dict(samples=len(a),windowMs=round(window_ms,3),samplesPerWindowSecond=round(len(a)*1000/window_ms,3),
        intervalEquivalentFps=round(float((len(a)-1)*1000/(a[-1]-a[0])),3) if len(a)>1 else None,
        gapMs=interval_stats(np.diff(a)))


def gestures(trace):
    groups=[]
    for zone,down in zip(('head','left','right'),[e for e in trace['events'] if e['type']=='pointerdown']):
        events=[e for e in trace['events'] if e['pointerId']==down['pointerId']]
        up=next(e for e in events if e['type'] in ('pointerup','pointercancel'))
        moves=[];pos=(down['x'],down['y'])
        for e in events:
            if e['type']!='pointermove':continue
            new=(e['x'],e['y'])
            if new!=pos:
                moves.append(e)
                pos=new
        if len(moves)<2:raise ValueError('Need two motion events to measure an actual drag')
        groups.append((zone,down,up,moves))
    if len(groups)!=3:raise ValueError('Expected head, left, right')
    return groups


def screen_window(pts, registered, state, decoded_change, start, end):
    """Count actual observations on the independent movie clock, including the left boundary."""
    previous=[i for i in registered if pts[i]<start]
    if not previous:raise ValueError('Window has no prior observed baseline')
    prev=previous[-1]
    indexes=[i for i in registered if start<=pts[i]<end]
    duration=end-start
    candidates=[]
    for i in indexes:
        if state[i]!=state[prev]:
            candidates.append(i)
        prev=i
    updates=[float(pts[i]) for i in candidates]
    all_gaps=np.diff([start,*updates,end])
    return dict(startVideoMs=round(float(start),3),endVideoMs=round(float(end),3),
        durationMs=round(float(duration),3),baselineNativeFrame=int(previous[-1]),videoSamples=len(indexes),
        updates=len(updates),fps=round(1000*len(updates)/duration,3),
        firstWaitMs=round(float(updates[0]-start if updates else duration),3),
        lastHoldMs=round(float(end-updates[-1] if updates else duration),3),
        betweenUpdates=interval_stats(np.diff(updates)),includingBoundaryGaps=interval_stats(all_gaps),
        updatePtsMs=[round(t,3) for t in updates],
        decodedAppearance={str(level):dict(updates=sum(decoded_change[i]>level for i in indexes),
                       fps=round(1000*sum(decoded_change[i]>level for i in indexes)/duration,3))
                       for level in (.1,.35,.7)})


def scoreboard(rows, limits, fps):
    if not rows:return None
    series={k:np.array([r[k] for r in rows]) for k in rows[0]}
    results={g:assess(series,limits,g,fps) for g in ('combined','adjacent_geometry','reference_shape')}
    active=GROUPS['combined']
    obs={k:observed(series,k) for k in active}
    alarms=[]
    for i,row in enumerate(rows):
        feats={k:round(row[k]/limits[k],5) for k in active if obs[k][i] and row[k]>limits[k]}
        if feats:alarms.append(dict(index=i,tMs=round(row['time_ms'],3),ratios=feats))
    return dict(groups=results,alarms=alarms)


def encode_csv(path,rows):
    with path.open('wb') as out,gzip.GzipFile(filename='',mode='wb',mtime=0,fileobj=out) as gz:
        with io.TextIOWrapper(gz,encoding='utf8',newline='') as writer:
            w=csv.DictWriter(writer,fieldnames=list(rows[0]))
            w.writeheader(); w.writerows(rows)


def compact(crop):
    # Low-pass to suppress pixel-grid / H.264 error, then compare relative
    # movements to the neutral observation in this same domain.
    return np.asarray(Image.fromarray(crop).resize((179,138),Image.Resampling.BOX),dtype=np.float32)


def held_appearance(pts, registered, lowpass, pointer_mask, start, end):
    """Read motion after the finger and the ordinary reaction have settled."""
    if end <= start:
        return None
    prev = next((i for i in reversed(registered) if pts[i] <= start), None)
    if prev is None:
        raise ValueError("No presented image at the beginning of a steady hold")
    updates = [i for i in registered if start < pts[i] < end]
    baseline = lowpass[prev]
    h, w = baseline.shape[:2]
    yy, xx = np.mgrid[:h, :w]
    design_x = 24 + (xx + .5) * 537 / w
    design_y = 15 + (yy + .5) * 415 / h
    regions = {}
    for name in ('crown', 'face', 'sill'):
        l, t, r, b = ROIS[name]
        mask = pointer_mask & (design_x >= l) & (design_x < r) & (design_y >= t) & (design_y < b)
        regions[name] = round(max((float(np.abs(lowpass[i][mask] - baseline[mask]).mean())
                                   for i in updates), default=0.), 4)
    return dict(durationMs=round(end-start, 3), newVideoSamples=len(updates),
                baselineSourceFrame=int(prev), peakRgbMae255=regions)


def save_observed(out, name, chips, ids, pts, src_hash, crop):
    # This is an evidence stream indexed by ordinal, not a playback-speed
    # rendition. Source frame numbers, marker IDs and original PTS are kept
    # losslessly in the companion index. No device exterior/UI is included.
    dest=out/(name+'-observed.mkv')
    subprocess.run(['ffmpeg','-v','error','-y','-f','rawvideo','-framerate','30',
        '-pixel_format','rgb24','-video_size','537x415','-i','pipe:0','-an',
        '-c:v','libx264rgb','-qp','0','-preset','fast','-threads','2',
        '-metadata','title=Design-space RGB evidence indexed by ordinal; original time in companion JSON',
        str(dest)],input=chips.tobytes(),check=True)
    rgb_hash=hashlib.sha256(chips.tobytes()).hexdigest()
    restored=rgb_movie(dest,'format=rgb24',537,415,3)
    if hashlib.sha256(restored.tobytes()).hexdigest()!=rgb_hash:
        raise ValueError('Observed crop archive changed a decoded RGB byte')
    index=dict(schema='luis.ios-observed-crop.v1',file=dest.name,mkvSha256=sha(dest),rgbSha256=rgb_hash,
        width=537,height=415,sourceVideoSha256=src_hash,sourceCropXYWH=list(crop),
        rawPtsMs=pts.tolist(),rawMarkerIds=ids.tolist(),observedFrames=len(chips),
        description='Native simctl observations after the scorer’s spatial crop/area resize. The MKV stores these RGB arrays at ordinal 30 fps. Use original PTS in this index for timing. Only frames with decoded marker IDs in the selected contiguous block are encoded.')
    index_file=out/(name+'-observed.json')
    index_file.write_text(json.dumps(index,separators=(',',':'))+'\n')


def compare(run, out, archive=False, observed_archive=None):
    name=run.name
    out.mkdir(parents=True,exist_ok=True)
    movie=run/'screen.mov'
    trace=json.loads((run/'trace.json').read_text())
    f=trace['frames']
    byid={r['id']:r for r in f}
    if observed_archive:
        native_index=json.loads(observed_archive.read_text())
        evidence=observed_archive.parent/native_index['file']
        if sha(evidence)!=native_index['mkvSha256']:raise ValueError('Observed MKV digest mismatch')
        pts=np.asarray(native_index['rawPtsMs']);ids=np.asarray(native_index['rawMarkerIds'])
        source_hash=native_index['sourceVideoSha256']
    else:
        pts=np.array(probe(movie))
        ids=marker_ids(movie,trace)
        source_hash=sha(movie)
    if len(pts)!=len(ids):raise ValueError('Decoded and probed display frame counts differ')
    # Startup/shutdown can show a marker from the previous WK process. Use
    # the longest chronological block that can be explained by this process.
    blocks=[];current=[];prev=0
    for i,mark in enumerate(ids):
        if int(mark) not in byid or mark<prev:
            if current:blocks.append(current)
            current=[]
        if int(mark) in byid:current.append(i);prev=mark
        else:prev=0
    if current:blocks.append(current)
    registered=max(blocks,key=lambda ix:len(set(ids[ix])))
    if len(set(ids[registered]))<len(f)*.4:raise ValueError('Insufficient validated marker coverage for run')
    first={}
    for i in registered:first.setdefault(int(ids[i]),int(i))
    gestures_input=gestures(trace)
    media_delta=np.median([pts[i]-byid[k]['endMs'] for k,i in first.items()])
    offset_p95=float(np.percentile([abs(pts[i]-byid[k]['endMs']-media_delta) for k,i in first.items()],95))
    rawmap=[dict(sourceFrame=int(i),sourcePtsMs=round(pts[i],3),paintId=int(ids[i]),
                 canvasSourceId=byid[int(ids[i])]['sourceId'],canvasPhase=byid[int(ids[i])]['phase'],
                 canvasZone=byid[int(ids[i])]['zone'] or '',canvasRafMs=round(byid[int(ids[i])]['rafMs'],3),
                 samePaintAsPrevious=int(n>0 and ids[i]==ids[registered[n-1]])) for n,i in enumerate(registered)]
    encode_csv(out/(name+'-display.csv.gz'),rawmap)
    neutral=np.asarray(Image.open(IOS.parent/'skeletal-player/reference-skin/neutral.png').convert('RGB'))
    threshold_path=TEMPORAL/'results/thresholds.json'
    thresholds=json.loads(threshold_path.read_text())['byHz']
    with_pixels=bool(trace['pixels'])
    l,t,w,h=art_rect(trace)
    # Only hold video RGB for current analysis. No overlays are removed before
    # shape scoring; the visible native pointer ring was present in the archive.
    sel='+'.join(f'eq(n,{i})' for i in registered)
    chips=rgb_movie(evidence,'format=rgb24',537,415,3) if observed_archive else rgb_movie(movie,f"select='{sel}',format=rgb24,crop={w}:{h}:{l}:{t}:exact=1,scale=537:415:flags=area",537,415,3)
    if len(chips)!=len(registered):raise ValueError('Observed images and marker rows differ in length')
    if observed_archive and hashlib.sha256(chips.tobytes()).hexdigest()!=native_index['rgbSha256']:
        raise ValueError('Observed RGB does not match the archived decoder')
    if archive:save_observed(out,name,chips,ids,pts,source_hash,[l,t,w,h])
    chip_by={i:c for i,c in zip(registered,chips)}
    ref_img={}; app_images={}; exact_keys={}; reader=TemporalMetrics(neutral); app_features={}; screen_features={}
    if with_pixels:
        for k in sorted({r['sourceId'] for r in f}):
            with Image.open(run/'frames'/f'{k:05}.png') as im:img=np.asarray(im.convert('RGB'))
            app_images[k]=img
            ref_img[k]=compact(img[15:430,24:561])
            exact_keys[k]=hashlib.sha256(img.tobytes()).digest()
            app_features[k]=reader.extract(img)
    lowpass_chips={i:compact(chip_by[i]) for i in registered}
    for k in registered:
        canvas=neutral.copy();canvas[15:430,24:561]=chip_by[k]
        screen_features[k]=reader.extract(canvas)
    zone_results={}
    for zone,down,up,moves in gestures_input:
        a,b=moves[0]['tMs'],moves[-1]['tMs'];duration=b-a
        paint=[p for p in f if a<=p['rafMs']<=b]
        changed=[p for p in paint if p['changed']]
        shown=[p for p in changed if p['id'] in first]
        seen=[];last_hash=None
        for p in paint:
            if p['id'] not in first:continue
            key=exact_keys.get(p['sourceId'],p['sourceId'])
            if key!=last_hash and (seen or p['changed']):
                seen.append(p);last_hash=key
        per_zone=[p for p in f if p['zone']==zone and p['phase'] in ('press','drag','release')]
        low=per_zone[0]['id'];high=per_zone[-1]['id']
        if low>1:low-=1
        if high+1 in byid:high+=1
        segment=[p for p in f if low<=p['id']<=high]
        iv=[i for i in registered if low<=ids[i]<=high]
        # Include one preceding native sample for the nonlinear hold/transition
        # and end after the last source ID is visible. Independent reset per shot.
        shot_lo=pts[first[per_zone[0]['id']]] if per_zone[0]['id'] in first else per_zone[0]['endMs']+media_delta
        shot_hi=pts[iv[-1]]
        active_shown=[i for i in registered if int(ids[i]) in {p['id'] for p in paint}]
        actual_window=(b-a)
        summary=dict(clockMs=dict(pointerDown=down['tMs'],pointerUp=up['tMs'],moveStart=a,moveEnd=b),
            videoExcerptMs=[round(float(shot_lo-130),3),round(float(min(shot_hi+220,pts[-1])),3)],
            paintIdRange=[low,high],movingDeliveredEvents=len(moves),
            raf=cadence([p['rafMs'] for p in paint],duration),
            changedPaint=cadence([p['rafMs'] for p in changed],duration),
            encodedPaint=cadence([pts[first[p['id']]] for p in shown],actual_window),
            encodedDistinctCanvas=cadence([pts[first[p['id']]] for p in seen],actual_window),
            changedPaintIds=[p['id'] for p in changed],encodedChangedPaintIds=[p['id'] for p in shown],
            recorderFramesInMotionIds=len(active_shown),
            drawMs=interval_stats([p['drawEndMs']-p['drawStartMs'] for p in changed]),
            readbackMs=interval_stats([p['captureMs'] for p in changed]),
            hardwareEventToJsMs=interval_stats([e['tMs']-e['eventMs'] for e in moves]))
        # Cut the recorder on its own PTS, not by selecting paints by rAF time.
        # This includes an already-produced state first displayed after the start.
        mask=np.ones((138,179),bool); yy,xx=np.mgrid[:138,:179]
        ax,ay,aw,ah=trace['viewport']['character']
        for e in [down,*moves,up]:
            px=((e['x']-ax)/aw*570-24)*179/537
            py=((e['y']-ay)/ah*475-15)*138/415
            mask &= (xx-px)**2+(yy-py)**2>10**2
        screen_state={i:exact_keys.get(byid[int(ids[i])]['sourceId'],byid[int(ids[i])]['sourceId'])
                      for i in registered}
        change={registered[0]:0.0}
        for prev_i,next_i in zip(registered,registered[1:]):
            change[next_i]=float(np.abs(lowpass_chips[next_i]-lowpass_chips[prev_i])[mask].mean())
        window=lambda delta:screen_window(pts,registered,screen_state,change,a+media_delta+delta,b+media_delta+delta)
        summary['independentVideoWindow']=window(0)
        summary['videoWindowTimingSensitivity']=dict(p95AbsSyncResidualMs=round(offset_p95,3),
                    earlier=window(-offset_p95),later=window(offset_p95))
        summary['independentVideoWindow']['stateEvidence']='raw canvas RGB hash' if with_pixels else 'changed source ID proxy'
        summary['eventSourceClockWindow']=screen_window(pts,registered,screen_state,change,
                    moves[0]['eventMs']+media_delta,moves[-1]['eventMs']+media_delta)
        # Both domains use RGB-only registration and the SAME measured display
        # clock/crop when paired. Also grade the app paint schedule independently.
        if with_pixels:
            for field, key in [('rafMs','appAtRafClockVs60'),('drawEndMs','appAtDrawReturnClockVs60'),
                               ('endMs','appAtPaintClockVs60')]:
                meter=TemporalMetrics(neutral)
                timeline=[meter.push_features(p[field],app_features[p['sourceId']]) for p in segment]
                summary[key]=scoreboard(timeline,thresholds['60'],60)
        paired_meter=TemporalMetrics(neutral); screen_meter=TemporalMetrics(neutral)
        paired=[];screen=[]
        for i in iv:
            p=byid[int(ids[i])]
            screen.append(screen_meter.push_features(pts[i],screen_features[i]))
            if with_pixels:paired.append(paired_meter.push_features(pts[i],app_features[p['sourceId']]))
        summary['videoAtNativePtsVs60']=scoreboard(screen,thresholds['60'],60)
        if with_pixels:
            summary['pairedAppAtNativePtsVs60']=scoreboard(paired,thresholds['60'],60)
        # Use archive's exact FPS nearest integer rule for a 30 Hz screen
        # replay per shot. If several observed samples map to one tick, keep
        # the last; otherwise hold the most recent source until a newer sample.
        ticks=np.floor(pts[iv]*30/1000+.5+1.e-9).astype(int)
        gridticks=np.arange(ticks[0],ticks[-1]+1)
        idx=np.searchsorted(ticks,gridticks,side='right')-1
        audit_ms=1000*gridticks/30
        sm=TemporalMetrics(neutral);am=TemporalMetrics(neutral)
        vi=[iv[j] for j in idx]
        srows=[sm.push_features(ms,screen_features[i]) for ms,i in zip(audit_ms,vi)]
        summary['videoOn30HzGrid']=scoreboard(srows,thresholds['30'],30)
        if with_pixels:
            arows=[am.push_features(ms,app_features[byid[int(ids[i])]['sourceId']]) for ms,i in zip(audit_ms,vi)]
            summary['pairedAppOn30HzGrid']=scoreboard(arows,thresholds['30'],30)
            chip0=compact(chip_by[registered[0]])
            ref0=ref_img[byid[int(ids[registered[0]])]['sourceId']]
            compare_pairs=[]
            for p in shown:
                i=first[p['id']]
                actual=compact(chip_by[i])-chip0
                expected=ref_img[p['sourceId']]-ref0
                mae=lambda x:round(float(np.abs(x[mask]).mean()),4)
                compare_pairs.append(dict(id=p['id'],nativeFrame=i,appDelta=mae(expected),
                    screenDelta=mae(actual),pairedDeltaError=mae(expected-actual)))
            summary['appearanceAgainstNeutral']=compare_pairs
            # Verify that the visible marker and artwork were composited
            # together: compare each actual picture with five candidate paints.
            # First subtract each medium's own neutral. Exclude unchanged and
            # near-identical neighbors where the phase cannot be distinguished.
            lag_errors={lag:[] for lag in range(-2,3)}
            best=0
            for p in per_zone:
                n=p['id']
                if n not in first or any(n+lag not in byid for lag in lag_errors):
                    continue
                cands={lag:ref_img[byid[n+lag]['sourceId']]-ref0 for lag in lag_errors}
                def distance(a,b):
                    return float(np.abs(a[mask]-b[mask]).mean())
                if min(distance(cands[0],cands[-1]),distance(cands[0],cands[1]))<.35:
                    continue
                actual=compact(chip_by[first[n]])-chip0
                err={k:distance(actual,v) for k,v in cands.items()}
                best+=int(err[0]<=min(err.values())+.00001)
                for k,v in err.items():lag_errors[k].append(v)
            summary['independentImageLagCheck']=dict(samples=len(lag_errors[0]),
                nearestIsMarkerId=best,distinguishMinimumMeanRgb255=.35,
                meanErrorByPaintOffset={str(k):round(float(np.mean(a)),4) if a else None
                                      for k,a in lag_errors.items()})
        if trace.get('vtuber') is not None:
            # Link display alerts to the sampled commands. Blinking and partial
            # occlusion remain visible to the unchanged display scorer.
            alert_context = []
            for alert in summary['videoOn30HzGrid']['alarms']:
                index = alert['index']
                triplet = [byid[int(ids[i])] for i in vi[max(0, index - 2):index + 1]]
                alert_context.append(dict(gridIndex=index, videoMs=alert['tMs'],
                    paintIds=[r['id'] for r in triplet], phases=[r['phase'] for r in triplet],
                    blink=[round(r['dynamics'].get('performance', {}).get('blink', 0.), 4)
                           for r in triplet]))
            summary['displayAlertContext'] = alert_context
            # All three native gestures pause ~550 ms at the drag endpoint. Allow
            # 260 ms for the force response, and stay 30 ms away from pointer-up.
            start = b + 260 + media_delta
            stop = up['tMs'] - 30 + media_delta
            summary['steadyHoldImage'] = held_appearance(pts, registered, lowpass_chips, mask, start, stop)
        zone_results[zone]=summary
    results=dict(schema='luis.ios-synchronous-trace.v1',name=name,pixels=with_pixels,
        rawVideoSha256=source_hash,traceSha256=sha(run/'trace.json'),sources=json.loads((run/'sources.json').read_text()),
        thresholdsSha256=sha(threshold_path),nativeScreenFrames=len(pts),appPaints=len(f),
        matchedEncodedFrames=len(registered),observedPaintIds=len(first),
        firstMarkerPts=round(float(pts[registered[0]]),3),lastMarkerPts=round(float(pts[registered[-1]]),3),
        clockOffsetMedianMs=round(float(media_delta),3),clockResidualMs=interval_stats([abs(pts[i]-byid[k]['endMs']-media_delta) for k,i in first.items()]),
        globals=dict(screenMarkerRectCss=trace['marker']['rect'],nativeViewport=trace['nativeViewport'],
                     cropXYWH=[l,t,w,h],scale=trace['nativeScale']),
        zones=zone_results,
        interpretation='Moving window is bounded by first and last distinct delivered pointer position updates. Paints are actual callbacks in that window. EncodedPaint retains IDs observed in simctl. Active rates exclude holds/idle. independentVideoWindow cuts screen PTS at first/last delivered changing input + median marker clock offset, comparing the previous encoded state across the left edge. alternate shifts use the P95 absolute sync residual. decodedAppearance counts changes in observed colors (RGB MAE after BOX downsampling and excluding a 30-design-pixel-radius touch path). app AtPaint and encodedDistinctCanvas remain paint-selected interval observations. With readback, changed canvas states are checked by RGBA hashes; light runs use changed source IDs. Video shape is measured with original simctl PTS and again after deterministic 30 Hz selection. The latter uses frozen 30 Hz limits. 60 Hz limits on irregular observed calendars are transfer diagnostics. App clocks report the rAF time, production draw return (a submission time for WebGL), and callback completion including optional readback, respectively. The clocks have independent origins; the fitted offset is not touch-to-photon latency.')
    if trace.get('vtuber') is not None:
        results['vtuber'] = trace['vtuber']
    (out/(name+'.json')).write_text(json.dumps(results,indent=2,allow_nan=False)+'\n')
    print(name,len(f),'paints,',len(first),'IDs observed,',len(registered),'encoded frames; crop',l,t,w,h)
    for z,s in zone_results.items():
        print(z,'moving ms',s['changedPaint']['windowMs'],'app/encoded',
            s['changedPaint']['intervalEquivalentFps'],s['encodedDistinctCanvas']['intervalEquivalentFps'],
            '30Hz screen',s['videoOn30HzGrid']['groups']['combined']['peakRatio'])

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,default=HERE/'results')
    parser.add_argument('--archive',action='store_true',help='Save a lossless, ordinal-indexed archive of exactly the scored native screen crops')
    parser.add_argument('--observed-archive',type=Path,help='Restore the screen inputs from a saved observed.json and its MKV, without the full simulator recording')
    args=parser.parse_args()
    compare(args.run,args.out,args.archive,args.observed_archive)
