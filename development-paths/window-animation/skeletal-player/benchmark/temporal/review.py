"""Generate small, inspectable holdout views from the same rows as the CSV."""
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from fixtures import apply_case
from decision import observed


METRICS = [
    ('raw_full_mae_per_s', '全画面 RGB 帧差', '1/s'),
    ('comp_face_mae_per_s', '配准后整脸帧差', '1/s'),
    ('comp_right_cheek_mae_per_s', '配准后右颊帧差', '1/s'),
    ('silhouette_speed_iod_s', '外形轮廓速度 P90', '眼距/s'),
    ('silhouette_accel_iod_s2', '外形轮廓加速度 P90', '眼距/s²'),
    ('face_contour_speed_iod_s', '下颌轮廓速度 P90', '眼距/s'),
    ('jaw_width_error_iod', '下颌宽度偏差', '眼距'),
    ('jaw_asymmetry_iod', '下颌两侧中心偏移', '眼距'),
    ('chin_error_iod', '下巴偏差', '眼距'),
    ('jaw_shape_mean_200ms', '下颌偏差 200 ms 均值', '眼距'),
    ('eye_spacing_error_iod', '眼距偏差', '眼距'),
    ('pose_error_iod', '纹理锚点残差', '眼距'),
]
LABELS = {
    'clean':'正常揉脸与折返', 'exposure':'亮度起伏',
    'silhouette_pop':'单帧轮廓跳位', 'jaw_collapse':'双侧下颌收窄',
    'chin_drift':'下巴缓慢漂移', 'cheek_shear':'单侧脸颊剪切', 'eye_spacing':'双眼间距改变',
}
# Use an onset for jumps, a plateau for slow drift, and the press/drag for controls.
def focus(case):
    if case['kind'] in ('clean','exposure'):
        return 50
    return case['startFrame'] + (60 if case['kind']=='chin_drift' else 0)


def montage(root, frames, case, idx, output):
    from PIL import ImageChops
    crops = []
    box = (24,15,561,430)
    if case['kind'] in ('chin_drift','jaw_collapse','cheek_shear'):
        box = (137,288,440,414)
    elif case['kind']=='eye_spacing':
        box = (151,215,427,315)
    for j in (idx-1, idx):
        frame = frames[j]
        with Image.open(root/frame['file']) as im:
            rgb = np.asarray(im.convert('RGB'))
        crops.append(Image.fromarray(apply_case(rgb,case,frame['tMs'])).crop(box))
    delta = ImageChops.difference(*crops).point(lambda v:min(255,4*v))
    w,h = crops[0].size
    canvas = Image.new('RGB',(3*w,h))
    for n,im in enumerate([*crops,delta]):
        canvas.paste(im,(n*w,0))
    canvas.save(output,optimize=True)


def matrix_plate(out, cases):
    # Scientific figure with consistent ratio scale and common 2.5 second x axis.
    rows = [('silhouette_speed_iod_s','Outer speed'),('face_contour_speed_iod_s','Jaw speed'),
            ('jaw_width_error_iod','Jaw width'),('chin_error_iod','Chin offset'),
            ('eye_spacing_error_iod','Eye spacing')]
    examples = [('clean','Clean cheek rub'),('silhouette_pop','One-frame shape jump'),
                ('chin_drift','Slow chin drift'),('eye_spacing','Eye spacing change')]
    plate = Image.new('RGB',(970,568),'#101c2b')
    d = ImageDraw.Draw(plate)
    def font(size):
        try:
            return ImageFont.truetype('DejaVuSans.ttf',size)
        except OSError:
            return ImageFont.load_default(size=size)
    def write(pos,s,size=13,color='#d9e6ed'):
        d.text(pos,s,font=font(size),fill=color)
    write((24,12),'Apricot   /   Geometry over time',24)
    write((25,47),'One held-out gesture, 60 Hz. Each cell is a measured value divided by its calibration limit.',14)
    x0, x1 = 174,937
    palette = [(26,50,71),(54,124,137),(105,195,171),(255,196,89),(229,83,72)]
    def color(r):
        return palette[0 if r<.25 else 1 if r<.6 else 2 if r<=1 else 3 if r<=2 else 4]
    legend = ['<0.25','0.25 - 0.6','0.6 - 1','>1 - 2','>2']
    for i,label in enumerate(legend):
        x = x0+i*137
        d.rectangle((x,78,x+14,89),fill=palette[i])
        write((x+21,74),label,13)
    keys = [m[0] for m in METRICS]
    for g,(kind,title) in enumerate(examples):
        case = next(c for c in cases if c['kind']==kind and c['level'] in ('control','medium'))
        y = 108+g*107
        write((25,y),title,16,'#ffffff')
        for j,(metric,label) in enumerate(rows):
            ratios = case['ratios'][keys.index(metric)]
            yrow = y+24+j*15
            write((25,yrow-3),label,12)
            for k,r in enumerate(ratios):
                a = x0+int((x1-x0)*k/len(ratios))
                b = x0+int((x1-x0)*(k+1)/len(ratios))
                d.rectangle((a,yrow,b-1,yrow+11),fill=color(r) if r is not None else '#777777')
    for j in range(6):
        x = x0+(x1-x0)*j/5
        write((int(x)-10,540),f'{j*.5:.1f}s',12)
    plate.save(out/'matrix.png',optimize=True)


def export_review(out, root, clips, takes, records, limits):
    clip = next(c for c in clips if c['id']=='hold-right-zig')
    record = {r['fixture']['id']:r for r in records}
    cases = []
    for meta,series in takes:
        c = meta['fixture']
        if meta['clip']!=clip['id'] or meta['fps']!=60:
            continue
        if c['positive'] and c['level']!='medium' and not (c['level']=='weak' and c['kind']=='chin_drift'):
            continue
        idx = focus(c)
        name = 'case-'+c['kind']+'-'+c['level']+'.png'
        montage(root,clip['frames'],c,idx,out/name)
        thresholds = [limits['60'][k] for k,_,_ in METRICS]
        def vector(values):
            return [round(float(x),7) if np.isfinite(x) else None for x in values]
        values = [vector(np.where(observed(series,k),series[k],np.nan)) for k,_,_ in METRICS]
        ratios = [vector(np.where(observed(series,k),series[k]/lim,np.nan)) for (k,_,_),lim in zip(METRICS,thresholds)]
        cases.append(dict(id=c['id'],kind=c['kind'],level=c['level'],label=LABELS[c['kind']]+
                          (' · 弱' if c['level']=='weak' else ' · 中' if c['level']=='medium' else ''),
                          verdict=record[c['id']]['combined']['state'],focusMs=round(clip['frames'][idx]['tMs'],3),
                          image='results/'+name,times=vector(series['time_ms']),ratios=ratios,values=values,
                          valid=series['tracking_valid'].astype(int).tolist(),thresholds=thresholds,
                          startMs=round(c['startMs'],3),endMs=round(c['endMs'],3)))
    data = dict(version=1,clip=clip['id'],fps=60,
                metrics=[dict(key=k,label=l,unit=u) for k,l,u in METRICS],cases=cases)
    (out/'review.json').write_text(json.dumps(data,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n')
    matrix_plate(out,cases)
