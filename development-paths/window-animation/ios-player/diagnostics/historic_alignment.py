"""Reproduce the shipped edit and trace its samples to original simctl display PTS."""
import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
from fractions import Fraction
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
IOS = HERE.parent
TEMPORAL = IOS.parent / 'skeletal-player/benchmark/temporal'
sys.path.insert(0, str(TEMPORAL))
from metrics import TemporalMetrics
from decision import GROUPS, observed

ALERTS = (83, 84, 153)
FIELD = 'face_contour_accel_iod_s2'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def probe(movie):
    data = json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0',
        '-show_entries','frame=pts:stream=time_base,width,height','-of','json',str(movie)]))
    clock = Fraction(data['streams'][0]['time_base'])
    return [float(clock*int(row['pts'])*1000) for row in data['frames']]


def edit_filter(first, cuts):
    filters = [f'[0:v]{first},split={len(cuts)}'+''.join(f'[s{i}]' for i in range(len(cuts)))]
    for i,c in enumerate(cuts):
        filters.append(f"[s{i}]trim=start={c['fromSec']:.2f}:end={c['toSec']:.2f},setpts=PTS-STARTPTS[c{i}]")
    filters.append(''.join(f'[c{i}]' for i in range(len(cuts)))+f'concat=n={len(cuts)}:v=1:a=0[out]')
    return ';'.join(filters)


def render(movie, graph, trailing):
    return subprocess.check_output(['ffmpeg','-v','error','-y','-i',str(movie),
        '-filter_complex',graph,'-map','[out]',*trailing])


def source_index_trace(raw, cuts):
    # Encode the native presentation-order index before the unmodified timing filter;
    # two gray samples store low and high bytes. No color conversion follows.
    graph = edit_filter("scale=16:2,format=gray,geq=lum='if(lt(X,8),mod(N,256),floor(N/256))',fps=30:start_time=0",cuts)
    pixels = np.frombuffer(render(raw,graph,['-pix_fmt','gray','-fps_mode','passthrough',
                                             '-f','rawvideo','-']),dtype=np.uint8).reshape(-1,2,16)
    return (pixels[:,0,0].astype(int)+256*pixels[:,0,8].astype(int)).tolist()


def crops(movie, vf, ids):
    h,w=415,537
    selector = '+'.join(f'eq(n,{i})' for i in ids)
    output = subprocess.check_output(['ffmpeg','-v','error','-i',str(movie),'-vf',
        f"select='{selector}',"+vf+',setpts=N/(60*TB)','-fps_mode','passthrough','-enc_time_base','1:60000','-pix_fmt','rgb24','-f','rawvideo','-'])
    values=np.frombuffer(output,np.uint8).reshape(len(ids),h,w,3)
    return dict(zip(ids,values))


def measure(stamps, chips, ids, neutral):
    meter = TemporalMetrics(neutral)
    rows = {}
    for i in ids:
        frame = neutral.copy()
        frame[15:430,24:561] = chips[i]
        rows[i] = meter.push(stamps[i],frame)
    return rows


def centroid_mae(a,b):
    return round(float(np.abs(a.astype('int16')-b).mean()),4)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--raw',type=Path,required=True,help='Original VFR screen.mov named in simulator-results')
    parser.add_argument('--out',type=Path,default=HERE/'results')
    args=parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    raw = args.raw
    metadata = json.loads((IOS/'simulator-results.json').read_text())
    cuts = metadata['demoVideo']['sourceSeconds']
    demo = IOS/'demo.mp4'
    assert sha(raw)==metadata['rawVideo']['sha256'] and sha(demo)==metadata['demoVideo']['sha256']
    with tempfile.TemporaryDirectory() as temp:
        reproduced = Path(temp)/'edit.mp4'
        graph=edit_filter('fps=30:start_time=0,scale=720:-2:flags=lanczos',cuts)
        render(raw,graph,['-an','-r','30','-c:v','libx264','-preset','fast','-crf','17','-pix_fmt','yuv420p',
                          '-movflags','+faststart',str(reproduced)])
        edit_sha = sha(reproduced)
    source = source_index_trace(raw,cuts)
    pts, demo_pts = probe(raw),probe(demo)
    assert len(source)==len(demo_pts)==211
    lengths = [round((c['toSec']-c['fromSec'])*30+1.e-4) for c in cuts]
    assert sum(lengths)==len(source)
    zones, ranges = {}, {}
    start=0
    for c,n in zip(cuts,lengths):
        zone = c['zone']
        zones.update({i:zone for i in range(start,start+n)})
        ranges[zone]=list(range(source[start],source[start+n-1]+1))
        start+=n
    post_crop = 'format=rgb24,crop=658:509:31:380:exact=1,scale=537:415:flags=area,format=rgb24'
    raw_ids = sorted({n for ids in ranges.values() for n in ids})
    native = crops(raw,'scale=720:1566:flags=lanczos,format=yuv420p,'+post_crop,raw_ids)
    compressed = crops(demo,post_crop,list(range(len(source))))
    grid = {i:native[s] for i,s in enumerate(source)}
    neutral=np.asarray(Image.open(IOS.parent/'skeletal-player/reference-skin/neutral.png').convert('RGB'))
    thresholds=json.loads((TEMPORAL/'results/thresholds.json').read_text())['byHz']
    limit=thresholds['30'][FIELD]
    def snapshot(row):
        return dict(accelIodPerS2=round(row[FIELD],6),ratioTo30HzLimit=round(row[FIELD]/limit,5),
                    chinErrorIod=round(row['chin_error_iod'],6),
                    faceValid=bool(row['face_valid']),silhouetteValid=bool(row['silhouette_valid']))
    summaries={}; raw_rows={}; bygrid={}; bymovie={}
    for zone,ids in ranges.items():
        ids_demo=[i for i,z in zones.items() if z==zone]
        raw_rows[zone]=measure(pts,native,ids,neutral)
        bygrid.update(measure(demo_pts,grid,ids_demo,neutral))
        bymovie.update(measure(demo_pts,compressed,ids_demo,neutral))
        distinct=len(set(source[i] for i in ids_demo))
        summaries[zone]=dict(demoFrames=len(ids_demo),nativeFramesInSpannedRange=len(ids),
                             distinctNativeFramesUsed=distinct,duplicatedSourceSelections=len(ids_demo)-distinct,
                             nativeFramesOmitted=len(ids)-distinct)
    rows=[]
    for i,s in enumerate(source):
        zone=zones[i]
        rows.append(dict(demoFrame=i,zone=zone,demoPtsMs=round(demo_pts[i],3),rawFrame=s,
            rawPtsMs=round(pts[s],3),nextRawPtsMs=round(pts[s+1],3),
            sourceRepeat=i>0 and zones[i-1]==zone and source[i-1]==s,
            native=snapshot(raw_rows[zone][s]),on30HzGridBeforeEncode=snapshot(bygrid[i]),
            compressedDemo=snapshot(bymovie[i]),prePostCropRgbMeanAbs=centroid_mae(grid[i],compressed[i])))
    diag=[]
    for i in ALERTS:
        zone=zones[i]
        native_lo,native_hi=source[i-2],source[i]
        diag.append(dict(demoFrame=i, precedingThree=[rows[j] for j in range(i-2,i+1)],
            nativeSequence=[dict(id=j,ptsMs=round(pts[j],3),deltaMs=round(pts[j]-pts[j-1],3),
                feature=snapshot(raw_rows[zone][j])) for j in range(native_lo,native_hi+1)]))
    report=dict(schema='luis.ios-historical-frame-alignment.v1',nativeSha256=sha(raw),demoSha256=sha(demo),
        reconstructedDemoSha256=edit_sha,byteExactReconstruction=edit_sha==sha(demo),
        ffmpeg=subprocess.check_output(['ffmpeg','-version'],text=True).splitlines()[0],
        framesAreZeroBased=True,accelField=FIELD,frozen30HzLimit=limit,
        scope='Native means decoded simctl VFR source, before 30 Hz sampling and a second H.264 encode. The same 720-wide spatial downsampling and design crop are used at all three stages. No original application-draw trace exists for this historical run. Native-PTS ratios against the 30 Hz limit are transfer diagnostics.',
        zones=summaries,alarms=diag,frames=rows)
    # Publish a small source excerpt at every dropped/duplicated point, decoded
    # losslessly between the archived native movie and the final demo.
    examples = [(207,208,209),(240,241,242)]
    sheet = Image.new('RGB',(3*274+12,2*392+34),'#142334')
    d=ImageDraw.Draw(sheet)
    d.text((8,7),'Original simulator observations | all native frames around the sampled step',fill='white')
    for idx,seq in enumerate(examples):
        for col,s in enumerate(seq):
            chip=Image.fromarray(native[s]).crop((128,214,398,387))
            x,y=5+274*col,28+idx*392
            sheet.paste(chip,(x,y))
            label=f'source #{s} | {pts[s]/1000:.4f}s'
            if s in (208,241):label+=' | omitted in edit'
            d.text((x,y+176),label,fill='#d9f5e6')
            prev_chip=Image.fromarray(native[s-1]).crop((128,214,398,387))
            delta=np.abs(np.asarray(chip).astype('int16')-np.asarray(prev_chip).astype('int16'))
            sheet.paste(Image.fromarray(np.clip(delta*4,0,255).astype('uint8')),(x,y+198))
            d.text((x,y+374),f'|source #{s} - #{s-1}| x4',fill='#d9f5e6')
    sheet.save(args.out/'historical-source.png',optimize=True)
    (args.out/'historical-alignment.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
    for a in diag:
        j=a['demoFrame'];print(j,'->',source[j],
            [(v['native']['ratioTo30HzLimit'],v['on30HzGridBeforeEncode']['ratioTo30HzLimit'],
              v['compressedDemo']['ratioTo30HzLimit']) for v in a['precedingThree']])

if __name__=='__main__':
    main()
