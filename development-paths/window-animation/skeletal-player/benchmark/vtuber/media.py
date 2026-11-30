"""Make a synchronized 60 Hz A/B film from the lossless production canvas samples."""
import argparse
from functools import lru_cache
import json
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
CROP = (24,15,561,430)
DARK = (25,34,34)
LIGHT = (239,245,243)
MINT = (162,221,204)
NAMES = {'head':'头顶','left':'左脸','right':'右脸'}


def make(cache,font_file):
    def font(size):return ImageFont.truetype(font_file,size)
    label,small,heading=font(21),font(16),font(29)
    m=json.loads((cache/'manifest.json').read_bytes())
    off,on=m['show']['off']['frames'],m['show']['on']['frames']
    assert [f['tMs'] for f in off]==[f['tMs'] for f in on]
    @lru_cache(maxsize=24)
    def load(name):
        with Image.open(cache/name) as im:return im.convert('RGB')

    def title(draw,width):
        draw.rectangle((0,0,width,44),fill=DARK)
        draw.text((17,8),'A   原触摸骨骼',font=label,fill=LIGHT)
        draw.text((width//2+17,8),'B   骨骼 ＋ VTuber 动作',font=label,fill=MINT)

    def phase(row):
        zone=NAMES.get(row['zone'],'')
        return {'idle':'静息','press':'按住'+zone,'drag':'滑动 · '+zone,'release':'松手回位'}.get(row['phase'],row['phase'])

    width,height=1080,504
    film=HERE/'comparison.mp4'
    movie=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24',
        '-s',f'{width}x{height}','-r','60','-i','pipe:0','-an','-vcodec','libx264',
        '-preset','fast','-crf','16','-pix_fmt','yuv420p','-movflags','+faststart',str(film)],stdin=subprocess.PIPE)
    try:
        for a,b in zip(off,on):
            image=Image.new('RGB',(width,height),DARK)
            pen=ImageDraw.Draw(image)
            title(pen,width)
            for left,row in [(0,a),(543,b)]:
                image.paste(load(row['file']).crop(CROP),(left,44))
                if row['pointer']:
                    x,y=row['pointer']; x=x*570/240-CROP[0]+left; y=y*475/200-CROP[1]+44
                    pen.ellipse((x-7,y-7,x+7,y+7),outline=(243,247,241),width=2)
                    pen.ellipse((x-9,y-9,x+9,y+9),outline=(62,87,81),width=1)
            pen.text((16,467),f"{b['tMs']/1000:05.2f} s   {phase(b)}",font=label,fill=LIGHT)
            pen.text((width-17,471),'同一触点 · 固定 60 Hz 取样',font=small,fill=MINT,anchor='ra')
            movie.stdin.write(image.tobytes())
    finally:
        movie.stdin.close()
        if movie.wait():raise RuntimeError('Encoding comparison film failed')
    if int(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_entries',
        'stream=nb_frames','-of','csv=p=0',str(film)]))!=len(off):raise ValueError('Film lost a frame')

    # Pair the exact times and crops. The small eye and fringe motions otherwise
    # become hard to inspect on mobile when viewed in the full silhouette.
    selections=[('静息 · 眨眼',1520,(164,224,413,313)),
                ('按住头顶',3450,(145,200,423,337)),
                ('揉左脸',7050,(146,235,390,367)),
                ('揉右脸',9900,(183,232,425,370))]
    sheet=Image.new('RGB',(900,60+len(selections)*192+24),DARK);pen=ImageDraw.Draw(sheet)
    pen.text((18,11),'同一时刻的局部实帧',font=heading,fill=LIGHT)
    for i,(name,time,box) in enumerate(selections):
        top=67+i*192
        frame=round(time*60/1000)
        pen.text((18,top),f'{off[frame]["tMs"]/1000:.2f} s   {name}',font=label,fill=LIGHT)
        for col,row in enumerate((off[frame],on[frame])):
            # Scale a small native crop to fit its panel without changing its aspect.
            scale=min(421/(box[2]-box[0]),148/(box[3]-box[1]))
            img=load(row['file']).crop(box).resize((round((box[2]-box[0])*scale),round((box[3]-box[1])*scale)),Image.Resampling.LANCZOS)
            left=10+col*448
            sheet.paste(img,(left+(428-img.width)//2,top+36));pen.text((left+7,top+42),'AB'[col],font=small,fill=LIGHT,stroke_width=2,stroke_fill=DARK)
    sheet.save(HERE/'contact-sheet.jpg',quality=93,subsampling=0)


if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('cache',type=Path)
    ap.add_argument('--font',help='Path to a Chinese TrueType or TTC font',default='/System/Library/Fonts/STHeiti Medium.ttc')
    a=ap.parse_args();make(a.cache,a.font)
