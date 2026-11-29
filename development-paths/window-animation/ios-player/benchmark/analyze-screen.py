"""Check a passive simctl capture with the real XCTest action-time brackets and viewport.
Usage: python3 analyze-screen.py screen.mov windows.json report.json.
Times are recording seconds. For epoch timestamps give epochAtFrameZero from ready-epoch.
art is the rectangle in viewport points corresponding to sourceRect in the canonical portrait.
A visible portrait commonly corresponds to [24,15,537,415], a full canvas to [0,0,570,475].
"""
from pathlib import Path
import json
import subprocess
import sys

import numpy as np
from PIL import Image

movie,specpath,out=map(Path,sys.argv[1:4])
s=json.loads(specpath.read_text())
ffprobe=['ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',str(movie)]
track=json.loads(subprocess.check_output(ffprobe))['streams'][0]
vw,vh=s['viewportPoints']
x,y,w,h=s['art']
dx,dy,dw,dh=s.get('sourceRect',[0,0,570,475])
sx,sy=track['width']/vw,track['height']/vh
if not(.98<sx/sy<1.02 and x>=0 and y>=0 and x+w<=vw+.01 and y+h<=vh+.01):
    raise ValueError('Viewport and portrait must lie inside the oriented video raster')
crop=[round(w*sx),round(h*sy),round(x*sx),round(y*sy)]
tests=s['actions']
epoch=s.get('epochAtFrameZero',0)
def relative(t):return float(t)-epoch
start,end=map(relative,s['baseline'])
finish=max(relative(a['settled'][1]) for a in tests)
assert start>=0 and end>start and finish>end
hz=20
start=int(start*hz)/hz
filter='fps='+str(hz)+':start_time=0,trim=start='+str(start)+':end='+str(finish+.1)+',setpts=PTS-STARTPTS,crop='+':'.join(map(str,crop))+':exact=1,scale='+str(dw)+':'+str(dh)+':flags=area,format=rgb24'
cmd=['ffmpeg','-hide_banner','-loglevel','error','-i',str(movie),'-vf',filter,'-r',str(hz),'-fps_mode:v','cfr','-f','rawvideo','-']
proc=subprocess.Popen(cmd,stdout=subprocess.PIPE)
def box(a,coordinates):
    l,t,r,b=coordinates
    if not(dx<=l<r<=dx+dw and dy<=t<b<=dy+dh):raise ValueError('ROI outside supplied sourceRect: '+repr(coordinates))
    return a[t-dy:b-dy,l-dx:r-dx]
rois={'head':[244,133,331,252],'left':[188,302,242,343],'right':[336,302,389,343],
      'leftHandContact':[183,419,205,426],'rightHandContact':[359,419,381,426],'sill':[249,417,321,428],
      'leftEye':[210,258,241,296],'rightEye':[336,258,366,296]}
neutral=[];rows=[];reference=None;i=0
while True:
    buf=proc.stdout.read(dw*dh*3)
    if not buf:break
    if len(buf)!=dw*dh*3:raise RuntimeError('Truncated raw frame')
    im=np.frombuffer(buf,dtype=np.uint8).reshape(dh,dw,3)
    t=start+i/hz;i+=1
    if t<=end:neutral.append(im.copy())
    if t<end:continue
    if reference is None:
        if len(neutral)<3:raise ValueError('Use at least 150ms of genuine untouched screen as reference')
        reference=np.median(neutral,axis=0).astype(np.int16)
    delta=np.abs(im.astype(np.int16)-reference)
    row={'t':round(t,3)}
    for label,rect in rois.items():
        roi=box(delta,rect)
        row[label]={'mean':round(float(roi.mean()),3),'fractionOver14':round(float((roi.max(axis=2)>14).mean()),4)}
    rows.append(row)
if proc.wait()!=0 or not rows:raise RuntimeError('No decoded movie frames')
def metrics(samples,k):
    return {'maxMean':round(max(row[k]['mean'] for row in samples),3),
        'medianMean':round(float(np.median([row[k]['mean'] for row in samples])),3),
        'peakFractionOver14':round(max(row[k]['fractionOver14'] for row in samples),4)}
def period(window):
    a,b=map(relative,window)
    if b<a: raise ValueError('Reversed time window')
    return [r for r in rows if a-1e-4<=r['t']<=b+1e-4]
results=[]
for action in tests:
    z=action['zone']
    active=period(action['active']);settled=period(action['settled'])
    if len(active)<2 or len(settled)<2:raise ValueError('Action lacks active or released frame samples')
    activeMetrics={k:metrics(active,k) for k in rois}
    settledMetrics={k:metrics(settled,k) for k in rois}
    # The movie is H.264, so compare noise-tolerant areas. Browser RGBA provides the exact-pixel assertions.
    checks={'visibleDuringGesture':activeMetrics[z]['peakFractionOver14']>=.035,
            'returnsNearStart':settledMetrics[z]['medianMean']<3.5,
            'supportStaysPut':all(activeMetrics[k]['maxMean']<3.5 for k in ['sill','leftHandContact','rightHandContact'])}
    results.append({'zone':z,'active':action['active'],'settled':action['settled'],'activeSamples':len(active),'settledSamples':len(settled),
        'activeMetrics':activeMetrics,'settledMetrics':settledMetrics,'checks':checks})
template = Path(__file__).resolve().parents[2] / 'skeletal-player/reference-skin/neutral.png'
original=np.asarray(Image.open(template).convert('RGB'),dtype=np.int16)[dy:dy+dh,dx:dx+dw]
# A severe crop/timing error can turn a changing toolbar into a fictitious passing gesture.
a=reference[20:-20:3,20:-20:3].ravel();b=original[20:-20:3,20:-20:3].ravel()
correlation=round(float(np.corrcoef(a,b)[0,1]),5)
report={'source':str(movie),'screenPx':track,'portraitCropPx':crop,'sourceRect':[dx,dy,dw,dh],'sampleHz':hz,
    'sampleCount':len(rows),'neutralToPortraitRgbCorrelation':correlation,'actions':results,
    'passed':correlation>.95 and all(all(a['checks'].values()) for a in results),'timeSeries':rows}
out.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
print('passed', report['passed'], 'portrait correlation', correlation)
if not report['passed']:
    sys.exit(1)
