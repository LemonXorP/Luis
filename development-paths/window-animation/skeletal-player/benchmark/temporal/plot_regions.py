"""Draw the screen-space samples and the local face probes used by the meter."""
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from metrics import ANCHORS, ROIS, TemporalMetrics

HERE = Path(__file__).resolve().parent


def render():
    with Image.open(HERE.parents[1]/'reference-skin/neutral.png') as im:
        master = im.convert('RGB')
    reader = TemporalMetrics(np.asarray(master))
    ref = reader.reference
    chart = Image.new('RGB',(1130,548),'#101c2b')
    d = ImageDraw.Draw(chart)
    def label(x,y,text,size=15):
        d.text((x,y),text,font=ImageFont.load_default(size=size),fill='#e4f1f4')
    label(16,9,'Apricot | Where stability is measured',24)
    views = [master.copy(),master.copy()]
    left, right = [ImageDraw.Draw(im) for im in views]
    ys = np.arange(67,378,6)
    for side in np.split(ref['outer'],2):
        for x,y in zip(side,ys):
            left.ellipse((x-2,y-2,x+2,y+2),fill='#48ead3')
    for name,box in ROIS.items():
        l,t,r,b = box
        left.rectangle((l,t,r-1,b-1),outline='#d3b2ff',width=2)
    for x,y,rx,ry in ANCHORS:
        right.rectangle((x-rx,y-ry,x+rx,y+ry),outline='#67ecff',width=2)
    for offset in [0,len(reader.jaw_rows)]:
        for i,y in enumerate(reader.jaw_rows):
            x = ref['shape'][offset+i]
            right.ellipse((x-1.6,y-1.6,x+1.6,y+1.6),fill='#ffbf69')
    for x,y in zip(reader.chin_grid[0][0],ref['shape'][2*len(reader.jaw_rows):]):
        right.ellipse((x-1.5,y-1.5,x+1.5,y+1.5),fill='#b8ff87')
    chart.paste(views[0].crop((24,15,561,430)),(15,62))
    # Preserve aspect ratio in the enlarged view by choosing the matching field of view.
    full = views[1].crop((129,145,471,410)).resize((535,415),Image.Resampling.LANCZOS)
    chart.paste(full,(579,62))
    label(16,492,'Screen: 104 outer-edge samples (teal), 6 RGB regions (violet).')
    label(579,492,'Face: 3 texture anchors (cyan), 24 jaw and 14 chin probes.')
    label(16,520,'Coordinates and reference pixels are specific to this artwork.',13)
    chart.save(HERE/'results/regions.png',optimize=True)


if __name__=='__main__':
    render()
