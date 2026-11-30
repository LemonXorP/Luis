"""Match the archived VFR screen to the fixed renderer's static-press poses."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

EXPECTED = '59e7449645d60f872cccbadd1717064cdcc3ab4cb292dead222ce054bb9e72ef'
BOX = (24,15,561,430)
# Independently fit the two lower irises / hair clip, and the jaw/chin below
# the touch circle. Temporal differences cancel static cross-renderer color error.
REGIONS = {
    'rigid': [(208,268,246,297),(332,268,370,297),(394,157,434,203)],
    'jaw': [(183,350,391,398)],
}
SAMPLES = {'left':[204,205,206,207,208,209], 'right':[238,239,240,241,242,243,244,245]}
def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def features(rgb):
    rgb=gaussian_filter(rgb.astype('f'),sigma=(1,1,0))
    x0,y0,*_=BOX
    return {k:np.concatenate([rgb[t-y0:b-y0:2,l-x0:r-x0:2].ravel() for l,t,r,b in boxes]) for k,boxes in REGIONS.items()}

def video_features(path, samples):
    stream=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_frames',
        '-show_entries','frame=best_effort_timestamp_time','-of','json',str(path)]))
    pts=[float(f['best_effort_timestamp_time']) for f in stream['frames']]
    rest=int(np.flatnonzero(np.asarray(pts)<=29.15)[-1])
    ids=sorted(set(samples+[rest]))
    select='+'.join(f'eq(n,{i})' for i in ids)
    vf=f"select='{select}',format=rgb24,crop=1102:852:52:637:exact=1,scale=537:415:flags=area"
    data=subprocess.check_output(['ffmpeg','-v','error','-i',str(path),'-vf',vf,'-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])
    frames=np.frombuffer(data,np.uint8).reshape(len(ids),415,537,3)
    return rest,pts,{i:features(rgb) for i,rgb in zip(ids,frames)}

def run(video, templates, out):
    if digest(video)!=EXPECTED:
        raise ValueError('Expected the registered historical simctl archive.')
    meta=json.loads((templates/'manifest.json').read_text())
    rest,pts,source=video_features(video,sum(SAMPLES.values(),[]))
    result={'sourceSha256':EXPECTED,'restFrame':rest,'renderer':meta['renderer'],'regionsXYXY':REGIONS,'fits':{}}
    for clip in meta['clips']:
        zone=clip['zone']
        templates_by_hash={}
        for f in clip['frames']:
            if f['image'] not in templates_by_hash:
                with Image.open(templates/f['image']) as im:
                    templates_by_hash[f['image']]=features(np.asarray(im.convert('RGB').crop(BOX)))
        bank={k:np.stack([templates_by_hash[f['image']][k] for f in clip['frames']]) for k in REGIONS}
        for k in bank:
            bank[k]-=bank[k][0].copy()
        rows=[]
        for idx in SAMPLES[zone]:
            row={'rawFrame':idx,'pts':pts[idx],'regions':{}}
            for k,ref in bank.items():
                obs=source[idx][k]-source[rest][k]
                errors=np.mean(np.abs(ref-obs),axis=1)
                best=int(errors.argmin())
                # A diagnostic tolerance in RGB levels. Near rest/plateau
                # several elapsed times have effectively identical pixels.
                near=np.flatnonzero(errors<=errors[best]+0.15)
                row['regions'][k]={'closestMs':best,'within015RgbMs':[int(near[0]),int(near[-1])],
                                    'mae255':round(float(errors[best]),3),
                                    'neutralMae255':round(float(errors[0]),3)}
            rows.append(row)
        result['fits'][zone]=rows
    result['method']='Each raw image is compared with a static-press template every 1 ms (0–150 ms) from the archived CPU renderer. Subtract the neutral image in each domain; blur sigma=1 design pixel and sample every other pixel before L1 fitting. Separate eye/clip and lower jaw fits. Times are inferred response phases, not measured application clocks. The near-optimum interval is a sensitivity band, not a confidence interval.'
    out.parent.mkdir(exist_ok=True,parents=True)
    out.write_text(json.dumps(result,indent=2)+'\n')
if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for k in ['video','templates','out']:p.add_argument('--'+k,type=Path,required=True)
    a=p.parse_args();run(a.video,a.templates,a.out)
