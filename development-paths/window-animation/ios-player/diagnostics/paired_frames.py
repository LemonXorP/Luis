"""Export a lossless correspondence sheet from a simultaneous simulator acquisition."""
import argparse
import csv
import gzip
import json
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from historic_alignment import HERE, probe, sha


def make_sheet(root, report_dir, zone, out, observed_index=None):
    report=json.loads((report_dir/(root.name+'.json')).read_text())
    if not report['pixels']:
        raise ValueError('An acquisition with raw Canvas readback is required')
    trace=json.loads((root/'trace.json').read_text())
    byid={f['id']:f for f in trace['frames']}
    with gzip.open(report_dir/(root.name+'-display.csv.gz'),'rt') as inp:
        all_rows=list(csv.DictReader(inp))
    if observed_index:
        archive=json.loads(observed_index.read_text())
        movie=observed_index.parent/archive['file']
        if sha(movie)!=archive['mkvSha256']:raise ValueError('Observed archive digest differs')
        pts=archive['rawPtsMs'];source_hash=archive['sourceVideoSha256']
    else:
        movie=root/'screen.mov';pts=probe(movie);source_hash=sha(movie)
    s=report['zones'][zone]
    peak=s['videoOn30HzGrid']['groups']['combined']['peakMs']
    frames=[r for r in all_rows if s['paintIdRange'][0]<=int(r['paintId'])<=s['paintIdRange'][1]]
    # Recreate the exact FPS grid selection from paired_analysis, then show
    # all native observations between its three contributing display samples.
    ticks=np.floor(np.array([pts[int(r['sourceFrame'])] for r in frames])*30/1000+.5+1.e-9).astype(int)
    t=round(peak*30/1000)
    picked=[max(0,int(np.searchsorted(ticks,g,side='right'))-1) for g in range(t-2,t+1)]
    around=frames[max(0,picked[0]-1):min(len(frames),picked[-1]+2)]
    src_indices=[int(r['sourceFrame']) for r in around]
    media_rows={int(r['paintId']):r for r in around}
    lo,hi=int(around[0]['paintId']),int(around[-1]['paintId'])
    if hi-lo>16:raise ValueError('Evidence interval spans more than sixteen paintings')
    x,y,w,h=report['globals']['cropXYWH']
    fw,fh=270,173
    left,top=128,214
    if observed_index:
        native_to_ordinal={int(r['sourceFrame']):i for i,r in enumerate(all_rows)}
        source=[native_to_ordinal[i] for i in src_indices]
        prep='format=rgb24,'
    else:
        source=src_indices
        prep=f'format=rgb24,crop={w}:{h}:{x}:{y}:exact=1,scale=537:415:flags=area,'
    ids='+'.join(f'eq(n,{i})' for i in source)
    vf=f"select='{ids}',"+prep+f"crop={fw}:{fh}:{left}:{top}:exact=1,setpts=N/(60*TB)"
    buf=subprocess.check_output(['ffmpeg','-v','error','-i',str(movie),'-vf',vf,
        '-pix_fmt','rgb24','-fps_mode','passthrough','-enc_time_base','1:60000','-f','rawvideo','-'])
    chips=np.frombuffer(buf,np.uint8).reshape(len(src_indices),fh,fw,3)
    screens=dict(zip(src_indices,chips))
    summary=[]
    margin=94
    width=margin+(hi-lo+1)*(fw+4)
    sheet=Image.new('RGB',(width,4*fh+155),'#122337');d=ImageDraw.Draw(sheet)
    d.text((8,8),f'{root.name} / {zone} | same observed paint IDs. Source times in each row use their own clock.',fill='white')
    d.text((7,38),'App canvas',fill='white')
    d.text((7,fh+73),'simctl VFR',fill='white')
    d.text((7,2*fh+111),'App |delta| x4',fill='white')
    d.text((7,3*fh+139),'Video |delta| x4',fill='white')
    last_app=last_screen=None
    def delta(a,b):
        return Image.fromarray(np.clip(4*np.abs(a.astype('int16')-b.astype('int16')),0,255).astype('uint8'))
    for j,i in enumerate(range(lo,hi+1)):
        f=byid[i];col=margin+j*(fw+4)
        path=root/f['png']
        with Image.open(path) as im:
            crop=im.convert('RGB').crop((left+24,top+15,left+24+fw,top+15+fh))
        sheet.paste(crop,(col,52))
        app=np.asarray(crop)
        if last_app is not None:
            sheet.paste(delta(app,last_app),(col,2*fh+121))
        last_app=app
        d.text((col,31),f"paint {i} | {f['rafMs']:.1f} ms | {f['phase']}",fill='white')
        r=media_rows.get(i)
        summary.append(dict(id=i,rawPngSha256=sha(path),paintRafMs=f['rafMs'],
                            sourceId=f['sourceId'],nativeFrame=int(r['sourceFrame']) if r else None,
                            ptsMs=float(r['sourcePtsMs']) if r else None))
        if r:
            n=int(r['sourceFrame'])
            sheet.paste(Image.fromarray(screens[n]),(col,fh+91))
            if last_screen is not None:
                sheet.paste(delta(screens[n],last_screen),(col,3*fh+150))
            last_screen=screens[n]
            d.text((col,fh+71),f"source #{n} | {float(r['sourcePtsMs'])/1000:.4f} s",fill='white')
        else:
            d.text((col+6,fh+143),'No matching paint ID in the recording',fill='#ffc86f')
    stem=f'{root.name}-{zone}-alignment'
    sheet.save(out/(stem+'.png'),optimize=True)
    (out/(stem+'.json')).write_text(json.dumps(dict(run=root.name,zone=zone,
        displaySeriesPeakMs=peak,displaySeriesPeakFeature=s['videoOn30HzGrid']['groups']['combined']['peakFeature'],
        benchmarkGridHz=30,selectedNativeFrameTriplet=[int(frames[j]['sourceFrame']) for j in picked],
        designCropXYXY=[left+24,top+15,left+24+fw,top+15+fh],recordingSha256=source_hash,
        traceSha256=sha(root/'trace.json'),frames=summary),indent=2)+'\n')
    print(stem,len(summary),'columns')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--zone',choices=['head','left','right'],required=True)
    parser.add_argument('--reports',type=Path,default=HERE/'results')
    parser.add_argument('--out',type=Path,default=HERE/'results')
    parser.add_argument('--observed-archive',type=Path,help='Use the published observed.json and its lossless MKV instead of screen.mov')
    args=parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    make_sheet(args.run,args.reports,args.zone,args.out,args.observed_archive)
