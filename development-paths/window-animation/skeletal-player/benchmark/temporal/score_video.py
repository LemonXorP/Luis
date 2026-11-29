"""Score the published iOS simulator demonstration against the locked browser thresholds."""
import argparse
import csv
import gzip
import hashlib
import io
import json
import subprocess
from fractions import Fraction
from itertools import accumulate
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from decision import GROUPS, assess, observed
from metrics import HEIGHT, ROIS, WIDTH, TemporalMetrics

HERE = Path(__file__).resolve().parent
IOS = HERE.parents[2] / 'ios-player'
NEUTRAL = HERE.parents[1] / 'reference-skin' / 'neutral.png'


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inspect_video(video, evidence):
    demo = evidence['demoVideo']
    if sha256(video) != demo['sha256']:
        raise ValueError('Video SHA-256 differs from simulator-results.json')
    entries = 'stream=width,height,codec_name,time_base,avg_frame_rate,nb_frames:frame=pts'
    probe = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_frames', '-show_streams',
        '-show_entries', entries, '-of', 'json', str(video)]))
    stream = {k:probe['streams'][0][k] for k in ('width','height','codec_name','time_base','avg_frame_rate','nb_frames')}
    for k in ('width', 'height', 'codec_name', 'nb_frames'):
        if stream[k] != demo[k]:
            raise ValueError(f'Simulator archive and decoded stream disagree on {k}')
    ticks = [int(frame['pts']) for frame in probe['frames']]
    if len(ticks) != int(demo['nb_frames']) or any(b <= a for a,b in zip(ticks,ticks[1:])):
        raise ValueError('Expected one strictly increasing display timestamp per decoded video frame')
    return stream, ticks


def edit_boundaries(demo, stream, ticks):
    # The public export joins three CFR excerpts. Round each source duration
    # up independently; 2.30, 2.35 and 2.35 seconds give 69, 71 and 71 frames.
    fps = Fraction(stream['avg_frame_rate'])
    lengths = []
    for excerpt in demo['sourceSeconds']:
        duration = Fraction(str(excerpt['toSec'])) - Fraction(str(excerpt['fromSec']))
        if duration <= 0:
            raise ValueError('Reversed source excerpt')
        frames = duration*fps
        lengths.append(-(-frames.numerator//frames.denominator))
    if sum(lengths) != len(ticks) or fps != 30:
        raise ValueError('Archived edit list does not explain the full demo at the expected 30 Hz')
    ends = list(accumulate(lengths))
    return list(zip([0]+ends[:-1], ends))


def crop_geometry(evidence, stream):
    raw = evidence['rawVideo']
    x, y, w, h = evidence['measurement']['imageRegistration']['fittedCropPx']
    if evidence['measurement']['portraitRectPhysicalPx'] != [w,h,x,y]:
        raise ValueError('Source portrait and its registration rectangle disagree')
    sx, sy = stream['width']/raw['width'], stream['height']/raw['height']
    bounds = [round(x*sx), round(y*sy), round((x+w)*sx), round((y+h)*sy)]
    l, t, r, b = bounds
    design = evidence['measurement']['sourceCropDesignPx']
    dx,dy,dw,dh = design
    if not (0 <= l < r <= stream['width'] and 0 <= t < b <= stream['height'] and
            0 <= dx < dx+dw <= WIDTH and 0 <= dy < dy+dh <= HEIGHT and
            all(dx <= a < c <= dx+dw and dy <= b0 < d <= dy+dh for a,b0,c,d in ROIS.values())):
        raise ValueError('A measured region falls outside the source video field of view')
    return [x,y,w,h], [l,t,r-l,b-t], design


def frame_rows(video, stream, ticks, boundaries, crop, design, neutral):
    x,y,w,h = crop
    dx,dy,dw,dh = design
    # Convert before cropping: the luma/chroma planes of 4:2:0 use different grids.
    video_filter = f'format=rgb24,crop={w}:{h}:{x}:{y}:exact=1,scale={dw}:{dh}:flags=area,format=rgb24'
    command = ['ffmpeg','-v','error','-i',str(video),'-map','0:v:0','-vf',video_filter,
               '-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','pipe:1']
    reference = neutral[dy:dy+dh,dx:dx+dw]
    frame = neutral.copy()
    clock = Fraction(stream['time_base'])
    starts = {a for a,_ in boundaries}
    samples, registration = [], []
    with subprocess.Popen(command,stdout=subprocess.PIPE) as proc:
        try:
            for i, pts in enumerate(ticks):
                buf = proc.stdout.read(dh*dw*3)
                if len(buf) != dh*dw*3:
                    raise ValueError(f'Incomplete decoded video frame {i}')
                crop_rgb = np.frombuffer(buf,dtype=np.uint8).reshape(dh,dw,3)
                t_ms = float(pts*clock*1000)
                frame[dy:dy+dh,dx:dx+dw] = crop_rgb
                if i in starts:
                    evaluator = TemporalMetrics(neutral)
                    # Verify registration on each first real frame; no adjustable
                    # transform is fitted to these measurements or to the alerts.
                    a,b = crop_rgb[::3,::3].ravel(), reference[::3,::3].ravel()
                    registration.append({
                        'frame':i, 'pearson':round(float(np.corrcoef(a,b)[0,1]),6),
                        'fullVisibleMeanAbsRgb':round(float(np.abs(crop_rgb.astype('f')-reference).mean()),4)})
                    previous_crop = None
                row = evaluator.push(t_ms, frame, skull=None)
                row['visible_crop_pair_mean_abs_rgb'] = 0. if previous_crop is None else float(
                    np.abs(crop_rgb.astype('f')-previous_crop).mean())
                previous_crop = crop_rgb
                samples.append(row)
            if proc.stdout.read(1) or proc.wait() != 0:
                raise ValueError('Display timestamps and decoded video frames do not match')
        finally:
            if proc.poll() is None:
                proc.kill()
    return samples, registration


def export_csv(path, excerpts, rows):
    with path.open('wb') as output, gzip.GzipFile(filename='',fileobj=output,mode='wb',mtime=0) as archive:
        with io.TextIOWrapper(archive,encoding='utf-8',newline='') as text:
            writer = csv.writer(text)
            writer.writerow(['gesture','frame','pts','start_of_excerpt',*rows[0]])
            for gesture,idx,pts,first in excerpts:
                writer.writerow([gesture,idx,pts,int(first),*[format(x,'.9g') for x in rows[idx].values()]])



def export_alert_strip(path, video, crop, design, records, ticks, time_base):
    """Save actual face crops around the temporal peak; no resynthesis or alignment."""
    alerts = [r for r in records if r['groups']['combined']['state'] == 'alert']
    if not alerts:
        return None
    x,y,w,h = crop
    dx,dy,dw,dh = design
    l,t,r,b = (152,229,422,402)
    cw,ch = r-l,b-t
    neighborhoods = [[max(rec['frameInterval'][0], rec['combinedPeakFrame']-lag) for lag in (2,1,0)]
                     for rec in alerts]
    source_ids = sorted({i for ids in neighborhoods for i in ids})
    select = '+'.join(f'eq(n,{i})' for i in source_ids)
    filters = (f"select='{select}',format=rgb24,crop={w}:{h}:{x}:{y}:exact=1,scale={dw}:{dh}:flags=area,"
               f"crop={cw}:{ch}:{l-dx}:{t-dy}:exact=1,format=rgb24")
    buf = subprocess.check_output(['ffmpeg','-v','error','-i',str(video),'-map','0:v:0','-vf',filters,
                                   '-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','pipe:1'])
    images = np.frombuffer(buf,dtype=np.uint8).reshape(len(source_ids),ch,cw,3)
    frames = dict(zip(source_ids,images))
    sheet = Image.new('RGB',(5*(cw+8)+8,len(alerts)*(ch+48)+4),'white')
    draw = ImageDraw.Draw(sheet)
    for row,(rec,ids) in enumerate(zip(alerts,neighborhoods)):
        y0 = row*(ch+48)+2
        draw.text((8,y0),f"{rec['gesture']} cheek  |  decoded RGB  |  {rec['groups']['combined']['peakFeature']}",fill='black')
        panels = [frames[i] for i in ids]
        labels = [f"frame {i}  |  {float(ticks[i]*time_base):.3f} s" for i in ids]
        for i,j in zip(ids,ids[1:]):
            diff = 3*np.abs(frames[j].astype(np.int16)-frames[i].astype(np.int16))
            panels.append(diff.clip(0,255).astype(np.uint8))
            labels.append(f'abs(frame {j} - frame {i}) x 3')
        for col,(pixels,label) in enumerate(zip(panels,labels)):
            x0 = 8+col*(cw+8)
            sheet.paste(Image.fromarray(pixels),(x0,y0+21))
            draw.text((x0,y0+23+ch),label,fill='black')
    sheet.save(path,optimize=True)
    return {'file':path.name,'sha256':sha256(path),'faceCropDesignXYXY':[l,t,r,b],
            'layout':'Each row shows three decoded face crops ending at the combined alert peak, then 3x absolute RGB differences of both consecutive pairs. Unaligned raw colors.'}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--video', type=Path, default=IOS/'demo.mp4')
    parser.add_argument('--evidence', type=Path, default=IOS/'simulator-results.json')
    parser.add_argument('--thresholds', type=Path, default=HERE/'results'/'thresholds.json')
    parser.add_argument('--out', type=Path, default=HERE/'results'/'ios-replay.json')
    args = parser.parse_args()
    evidence = json.loads(args.evidence.read_text())
    policy = json.loads(args.thresholds.read_text())
    if policy['groups'] != GROUPS:
        raise ValueError('Threshold groups differ from the imported release policy')
    limits = policy['byHz']['30']
    stream, ticks = inspect_video(args.video,evidence)
    demo = evidence['demoVideo']
    bounds = edit_boundaries(demo,stream,ticks)
    raw_crop, crop, design = crop_geometry(evidence,stream)
    neutral = np.asarray(Image.open(NEUTRAL).convert('RGB'))
    rows, checks = frame_rows(args.video,stream,ticks,bounds,crop,design,neutral)
    records, tags = [], []
    for excerpt,(a,b),reg in zip(demo['sourceSeconds'],bounds,checks):
        part = rows[a:b]
        series = {key:np.array([r[key] for r in part]) for key in part[0]}
        groups = {name:assess(series,limits,name,30) for name in GROUPS}
        # A generous correspondence check transferred from the existing archived
        # assay; a failed crop registration makes all shape scores advisory.
        reg['passesPearsonAbove0_95'] = reg['pearson'] > .95
        combined = groups['combined']
        feature_names = GROUPS['combined']
        alert_frames = []
        available = {name:observed(series,name) for name in feature_names}
        for j, row in enumerate(part,a):
            failures = {k:round(row[k]/limits[k],5) for k in feature_names
                        if available[k][j-a] and row[k] > limits[k]}
            if failures:
                alert_frames.append({'frame':j,'pts':ticks[j],'timeMs':round(row['time_ms'],3),
                                     'exceededRatios':failures})
        peak_frame = None
        if combined['peakMs'] is not None:
            peak_frame = a+int(np.abs(series['time_ms']-combined['peakMs']).argmin())
        transfer_state = combined['state'] if reg['passesPearsonAbove0_95'] else 'review'
        tags.extend((excerpt['zone'],i,ticks[i],i==a) for i in range(a,b))
        records.append(dict(gesture=excerpt['zone'],sourceExcerpt=excerpt,frameInterval=[a,b],
                            firstPtsMs=round(part[0]['time_ms'],3),lastPtsMs=round(part[-1]['time_ms'],3),
                            firstFrameRegistration=reg,minAnchorNcc=round(float(series['anchor_min_ncc'].min()),5),
                            nearRepeatPairsAtMost0_1Rgb=int((series['visible_crop_pair_mean_abs_rgb'][1:]<=.1).sum()),
                            pairCount=len(part)-1, groups=groups, transferState=transfer_state,
                            combinedAlertFrames=alert_frames,combinedPeakFrame=peak_frame))
    args.out.parent.mkdir(parents=True,exist_ok=True)
    csv_path = args.out.with_suffix('.csv.gz')
    export_csv(csv_path,tags,rows)
    strip_path = args.out.with_name(args.out.stem+'-worst.png')
    strip = export_alert_strip(strip_path,args.video,crop,design,records,ticks,Fraction(stream['time_base']))
    report = dict(schema='luis.temporal-shape.ios-transfer.v1',purpose='Unlabelled transfer diagnostic',
                  device=evidence['device'],os=evidence['os'],input=evidence['input'],
                  videoSha256=sha256(args.video),archiveEvidenceSha256=sha256(args.evidence),
                  thresholdSha256=sha256(args.thresholds),neutralSha256=sha256(NEUTRAL),
                  codeSha256={p.name:sha256(p) for p in [Path(__file__),HERE/'decision.py',HERE/'metrics.py']},
                  framesCsv=csv_path.name,framesCsvSha256=sha256(csv_path),
                  stream=stream,frameCount=len(ticks),validAdjacentPairs=sum(b-a-1 for a,b in bounds),
                  geometry=dict(sourceRaster=[evidence['rawVideo']['width'],evidence['rawVideo']['height']],
                                sourceRectXYWH=raw_crop,demoRectXYWH=crop,designRectXYWH=design,
                                measuredCanvas=[WIDTH,HEIGHT]),
                  method='Integer PTS × stream time_base, native frame order. Reset adjacent differences, velocity and 200 ms history at each excerpt start. Use the neutral artwork as the appearance reference; estimate a rigid, scale-preserving skull transform from RGB anchors at each frame. The measured crop is area-resized; only the unobserved canvas border is padded from the neutral image.',
                  interpretation='30 Hz thresholds were frozen on lossless browser canvas replays using renderer skull metadata. This H.264 edit has compression, resampling and an unknown rate of distinct rendered poses, and uses RGB-only registration. A flagged frame requests original-frame review. No human defect labels exist for these excerpts, so accuracy, recall and production acceptance are unmeasured.',
                  constraints=['Full-frame raw MAE includes fixed padding outside the recorded field. The source crop and all sampled named ROIs are explicit above. The CSV includes the observed-field-only per-pair mean absolute RGB difference in 0–255 units.',
                               'nearRepeatPairsAtMost0_1Rgb counts adjacent observed crops with mean absolute RGB difference ≤ 0.1. A held gesture and repeated recording frames can both contribute.',
                               'The clips omit test waits; cut points are derived by rounding each archived source duration up to an encoded frame. Source GPU presentation timestamps and the unedited recording are absent. PTS used here are those of the distributed edit.',
                               'The UI draws a visible touch indicator in the recorded portrait. It can contribute to pixel differences around a touched cheek or crown.',
                               'Devices and physical interaction not represented by this simulator recording are untested.'],
                  alertsImage=strip,clips=records)
    args.out.write_text(json.dumps(report,indent=2,ensure_ascii=False,allow_nan=False)+'\n')
    for clip in records:
        print(clip['gesture'],clip['groups']['combined']['state'],clip['groups']['combined']['peakRatio'],
              'registration',clip['firstFrameRegistration']['pearson'])
    print('Scored',len(ticks),'display frames;', report['validAdjacentPairs'],'within-excerpt pairs.')


if __name__ == '__main__':
    main()
