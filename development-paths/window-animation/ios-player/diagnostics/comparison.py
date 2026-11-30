"""Make side-by-side evidence on the union of both native presentation clocks."""
import argparse
import bisect
import hashlib
import json
import subprocess
import tempfile
from fractions import Fraction
from pathlib import Path

import numpy as np
from PIL import Image

EPOCH_HZ = 600
SIZE = (404,312)
ZONES = ('head','left','right')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ffprobe(path):
    meta=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0',
        '-show_frames','-show_streams','-show_entries','stream=time_base:frame=pts','-of','json',str(path)]))
    unit=Fraction(meta['streams'][0]['time_base'])
    return [round(int(f['pts'])*unit*EPOCH_HZ) for f in meta['frames']]


def get_track(run,stats,zone):
    tr=json.loads((run/'trace.json').read_text())
    report=json.loads(stats.read_text())
    movie=run/'screen.mov'
    if sha(movie)!=report['rawVideoSha256'] or sha(run/'trace.json')!=report['traceSha256']:
        raise ValueError('Trace and movie do not correspond to the analysis')
    timestamps=ffprobe(movie)
    k=ZONES.index(zone)
    start=[e['tMs'] for e in tr['dispatches'] if e['type']=='down'][k]
    stop=[e['tMs'] for e in tr['dispatches'] if e['type']=='up'][k]
    anchor=round((report['clockOffsetMedianMs']+start)*EPOCH_HZ/1000)
    begin=anchor-round(.12*EPOCH_HZ)
    duration=round((stop-start+400)*EPOCH_HZ/1000)
    first=max(0,bisect.bisect_right(timestamps,begin)-1)
    last=bisect.bisect_right(timestamps,begin+duration)-1
    l,t,w,h=report['globals']['cropXYWH']
    vf=f"select='between(n,{first},{last})',format=rgb24,crop={w}:{h}:{l}:{t}:exact=1,scale={SIZE[0]}:{SIZE[1]}:flags=area"
    raw=subprocess.check_output(['ffmpeg','-v','error','-i',str(movie),'-vf',vf,
                         '-fps_mode','passthrough','-enc_time_base','1:600','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])
    imgs=np.frombuffer(raw,dtype=np.uint8).reshape(last-first+1,SIZE[1],SIZE[0],3)
    samples={max(0,timestamps[i]-begin):j for j,i in enumerate(range(first,last+1))}
    return imgs,samples,duration,dict(movieSha256=report['rawVideoSha256'],traceSha256=report['traceSha256'],
                                      firstNativeFrame=first,lastNativeFrame=last,pointerDownPtsSec=anchor/EPOCH_HZ,
                                      maxClockResidualMs=report['clockResidualMs']['max'])


def render(zone,before,after,br,ar,out):
    parts=[get_track(before,br,zone),get_track(after,ar,zone)]
    end=max(p[2] for p in parts)
    ticks=sorted(set([end]).union(*(p[1].keys() for p in parts)))
    target=out/(zone+'.mp4')
    with tempfile.TemporaryDirectory() as tmp:
        folder=Path(tmp)
        rows=['ffconcat version 1.0']
        for n,t in enumerate(ticks):
            panels=[]
            for images,positions,_,_ in parts:
                idx=positions[max(q for q in positions if q<=t)]
                panels.append(images[idx])
            pixels=np.concatenate((panels[0],np.full((SIZE[1],4,3),32,dtype='uint8'),panels[1]),axis=1)
            fname=f'{n:04}.png';Image.fromarray(pixels).save(folder/fname,compress_level=1)
            rows.extend([f'file {fname}','option framerate 600'])
            if n+1<len(ticks):rows.append(f'duration {(ticks[n+1]-t)/EPOCH_HZ:.9f}')
        listing=folder/'list.ffconcat';listing.write_text('\n'.join(rows)+'\n')
        subprocess.run(['ffmpeg','-v','error','-y','-safe','0','-f','concat','-i',str(listing),
            '-fps_mode','passthrough','-enc_time_base','1:600','-video_track_timescale','600',
            '-c:v','libx264','-bf','0','-pix_fmt','yuv420p','-crf','15','-movflags','+faststart',str(target)],check=True)
    if ffprobe(target)!=ticks:raise ValueError('Output has lost a native presentation timestamp: '+zone)
    return dict(zone=zone,sources=[p[3] for p in parts],frames=len(ticks),durationMs=end/EPOCH_HZ*1000,
                gridTicks=ticks,movie=target.name,sha256=sha(target))


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('before','after','before-report','after-report','out'):p.add_argument('--'+name,type=Path,required=True)
    a=p.parse_args();a.out.mkdir(parents=True,exist_ok=True)
    media=[render(z,a.before,a.after,a.before_report,a.after_report,a.out) for z in ZONES]
    (a.out/'media.json').write_text(json.dumps({'clockHz':EPOCH_HZ,'source':'simctl VFR native screen',
        'alignment':'The clip begins 120 ms before the JS pointer-down dispatch mapped to movie time by the median labelled presentation offset. Holds the most recent native frame on each side. No interpolation. Screen crop is area resampled, then visually re-encoded; numerical scoring uses the source.',
        'compared':media},indent=2)+'\n')
