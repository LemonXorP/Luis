"""Rebuild Apricot's visible plates, occlusion fills and displacement weights."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
DEFAULT_SOURCE = HERE.parent / 'examples' / 'apricot' / 'idle.png'
LABELS = ['background', 'backHair', 'body', 'face', 'cheekLeft', 'cheekRight',
          'eyeWhiteLeft', 'irisLeft', 'lashLeft', 'eyeWhiteRight', 'irisRight', 'lashRight',
          'frontHair', 'copperFringe', 'starClip', 'sill', 'fingersLeft', 'fingersRight']
DRIVERS = {'frontHair':'head', 'copperFringe':'head', 'cheekLeft':'left', 'cheekRight':'right'}


def kernel(radius):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2*radius+1, 2*radius+1))


def grow(m, radius):
    return cv2.dilate(m.astype(np.uint8), kernel(radius)).astype(bool)


def close(m, radius):
    return cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_CLOSE, kernel(radius)).astype(bool)


def solid_components(m, min_area=0):
    contours, _ = cv2.findContours(m.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    out = np.zeros(m.shape, np.uint8)
    for c in contours:
        if cv2.contourArea(c) >= min_area:
            cv2.drawContours(out, [c], -1, 1, cv2.FILLED)
    return out.astype(bool)


def polygon(shape, points):
    out = np.zeros(shape, np.uint8)
    cv2.fillPoly(out, [np.array(points,dtype=np.int32)], 1)
    return out.astype(bool)


def segment(rgb, ann):
    h,w=rgb.shape[:2]
    y,x=np.mgrid[:h,:w]
    r,g,b=rgb.astype(float).transpose(2,0,1)
    region=lambda name: polygon((h,w),ann[name])
    # Each visible pixel has exactly one owner. Black gaps between the hair
    # locks remain background. The remaining back of the bob owns the silhouette.
    owner=np.zeros((h,w),np.uint8)
    def assign(id_, mask):
        owner[mask]=LABELS.index(id_)
    foreground=close(rgb.max(axis=2)>10,1) & (y<ann['sillY'])
    skin=(r>157)&(g>96)&(b>72)&(g-b<55)&(g>r*.57)&(r>b+8)
    front=foreground & region('frontHair')
    assign('backHair',foreground)
    assign('frontHair',front)
    body=region('body') & foreground
    assign('body',body)
    face=solid_components(close(skin & region('faceLimit'),1),4)
    assign('face',face)
    # Thin copper and star outlines use hand paths, clipped to the head.
    copper=region('copperFringe')&foreground
    assign('copperFringe',copper)
    assign('starClip',region('starClip')&foreground)
    for side in ('Left','Right'):
        # Fill enclosed dark features by construction (iris pupil and white
        # specular highlights stay part of the same independent iris plate).
        eye=region('eye'+side)
        iris_hint=region('iris'+side)
        iris_green=iris_hint & (g>r*.96) & (g>b*1.13) & (r<244)
        iris=solid_components(close(iris_green,2),100)
        iris=grow(iris,1)&eye
        lash=eye & (r<149) & (g<93) & (r>g*1.18+7)
        # The lower rim and the scattered lower-line accents belong to the lid.
        outer=(eye & ((y<253)|(y>293)|
                       ((x<(200 if side=='Left' else 325))|(x>(249 if side=='Left' else 374)))))
        lash=lash & (outer | ~iris)
        assign('eyeWhite'+side,region('aperture'+side))
        assign('iris'+side,iris)
        assign('lash'+side,lash)
        cx,cy=ann['anchors']['left' if side=='Left' else 'right']
        cheek=((x-cx)/42)**2+((y-cy)/24)**2<=1
        # Keep the front cheek inside the main face. Side locks and the
        # separated ear islands are visually fixed.
        cheek &= (x >= 192) if side=='Left' else (x <= 381)
        clean_skin=(r>213)&(g>132)&(b>100)
        if side=='Right':
            for fx,fy,rad in ann['frecklesRight']:
                clean_skin|=(x-fx)**2+(y-fy)**2 <= rad**2
        cheek &= (owner==LABELS.index('face')) & clean_skin
        _,components=cv2.connectedComponents(cheek.astype(np.uint8))
        cheek=components==components[cy,cx]
        assign('cheek'+side,cheek)
    assign('sill',y>=ann['sillY'])
    # Keep the contour ink that surrounds the connected palm/curled fingers.
    for side in ('Left','Right'):
        roi=region('hand'+side)
        flesh=(r>174)&(g>101)&(b>77)&(r-b>30)&(r-g>17)
        palm=solid_components(close(flesh&roi,2),300)
        # The contact shadow and anti-aliased contour travel with the hand.
        hand=grow(palm,2)&roi
        hand |= grow(palm,5)&(y>=ann['sillY'])
        assign('fingers'+side,hand)
    return {name:owner==i for i,name in enumerate(LABELS)}


def sample_material(rgb, donor, sigma=12):
    # Normalized convolution of known same-material pixels gives a continuous
    # low-frequency underpainting, including wide occlusions. A wider pass
    # supplies background color where there are no local donors.
    if not donor.any():
        raise ValueError('empty material donor')
    source=rgb.astype(np.float32)
    valid=donor.astype(np.float32)
    def blurred(scale):
        total=cv2.GaussianBlur(valid,(0,0),scale)
        color=cv2.GaussianBlur(source*valid[:,:,None],(0,0),scale)
        return color/np.maximum(total[:,:,None],1e-6), total
    local,coverage=blurred(sigma)
    wide,_=blurred(max(45,sigma*2.5))
    mix=np.clip(coverage/.06,0,1)[:,:,None]
    return np.clip(np.rint(local*mix+wide*(1-mix)),0,255).astype(np.uint8)


def build_fills(rgb,vis,ann):
    h,w=rgb.shape[:2]
    y,x=np.mgrid[:h,:w]
    r,g,b=rgb.astype(float).transpose(2,0,1)
    visible_hair=vis['backHair']|vis['frontHair']
    hair_donor=visible_hair&(r>48)&(r<162)&(r>g*1.3)&(b<g)
    face_donor=vis['face']&(r>225)&(g>150)&(r>b+24)&(g>b+4)
    brown=sample_material(rgb,hair_donor)
    skin=sample_material(rgb,face_donor)
    records=[]
    def add(layer,occ,mask,image,method):
        mask=mask & vis[occ]
        if not mask.any():
            raise ValueError(f'empty hidden fill {layer}/{occ}')
        records.append((layer,occ,mask,image,method))
    # A short internal extension of the rear bob behind front locks. Keep the
    # black background on the outside of the silhouette, including the crown.
    head=visible_hair|vis['copperFringe']|vis['starClip']|vis['face']
    deep_head=~grow(~head,8)
    lower_front=grow(vis['backHair'],36)
    add('backHair','frontHair',deep_head & (lower_front | (y<219)),brown,'smooth brown underpainting inside the front locks')
    add('backHair','copperFringe',deep_head & (y<236),brown,'stationary rear cap beneath both moving hair plates')
    add('backHair','starClip',vis['starClip'],brown,'stationary bob behind the clasp and overlying front lock')
    face_near=grow(vis['face']|vis['cheekLeft']|vis['cheekRight'],24)
    for occ in ('frontHair','copperFringe'):
        add('face',occ,face_near & (y>153) & (x>160)&(x<406),skin,'extend nearby face skin behind fringe')
    for side in ('Left','Right'):
        cheek='cheek'+side
        # Meet the approved visible skin continuously around the matte;
        # under the blush/freckles replace the texture with nearby clean skin.
        distance=cv2.distanceTransform(vis[cheek].astype(np.uint8),cv2.DIST_L2,5)
        f=np.clip((distance-.5)/11,0,1)
        f=f*f*(3-2*f)
        if side=='Right':
            # The original freckle marks must not remain on the underpainting
            # when the small moving plate carries them across the face.
            for fx,fy,rad in ann['frecklesRight']:
                f[(x-fx)**2+(y-fy)**2 <= (rad+3)**2]=1
        f=f[:,:,None]
        skin_plate=np.rint(skin*f+rgb*(1-f)).astype(np.uint8)
        add('face',cheek,vis[cheek],skin_plate,'smooth skin below the movable marking, matched perimeter')
        white='eyeWhite'+side; iris='iris'+side; lash='lash'+side
        for occ in (white,iris,lash):
            add('face',occ,vis[occ],skin,'rebuild skin below removable eye plates')
        # Reconstruct off-white sclera from the visible lateral eye whites.
        source=vis[white]&(r>175)&(g>140)&(b>128)&(r-g<50)
        sclera=sample_material(rgb,source,8)
        add(white,iris,vis[iris],sclera,'nearest visible sclera beneath iris')
        add(white,lash,grow(polygon((h,w),ann['aperture'+side]),2),sclera,'extend sclera under the inner lid edge')
    add('frontHair','copperFringe',vis['copperFringe']&(y<235),brown,'interior brown cap beneath copper strand')
    add('frontHair','starClip',vis['starClip'],brown,'brown hair beneath opaque metal accessory')
    # Interpolate along each original sill scanline between the uncovered
    # samples either side of each hand, preserving the 3-row lip highlight.
    replacement=rgb.copy()
    occupied=grow(vis['fingersLeft']|vis['fingersRight'],6)
    for row in range(ann['sillY'],h):
        valid=~occupied[row]
        for c in range(3):
            replacement[row,:,c]=np.rint(np.interp(np.arange(w),np.flatnonzero(valid),rgb[row,valid,c]))
    for occ in ('fingersLeft','fingersRight'):
        add('sill',occ,(y>=ann['sillY']),replacement,'same-scanline interpolation across hidden sill')
    return records


def weights(vis,ann):
    h,w=vis['face'].shape
    y,x=np.mgrid[:h,:w]
    eye=vis['eyeWhiteLeft']|vis['eyeWhiteRight']|vis['irisLeft']|vis['irisRight']|vis['lashLeft']|vis['lashRight']
    anchors=ann['anchors']
    for name in ('head','left','right'):
        cx,cy=anchors[name]
        rx,ry=(139,103) if name=='head' else (57,43)
        t=np.clip(1-((x-cx)/rx)**2-((y-cy)/ry)**2,0,1)
        field=t*t*(3-2*t)
        protect=eye | vis['starClip'] | vis['sill'] | vis['fingersLeft'] | vis['fingersRight']
        if name=='head':
            # The lower fringe has a narrow contact with the eyebrows. Keep this
            # part quiet while the broad crown and upper copper strand move.
            q=np.clip((218-y)/44,0,1)
            field*=q*q*(3-2*q)
        else:
            cheek=vis['cheek'+('Left' if name=='left' else 'Right')]
            inside=cv2.distanceTransform(cheek.astype(np.uint8),cv2.DIST_L2,5)
            q=np.clip((inside-1)/13,0,1)
            field*=.18+.82*q*q*(3-2*q)
            if name=='right':
                # Transport the identifying freckle constellation together.
                # Cover both its rest position and its possible destination
                # under inverse sampling so all three dots share a displacement.
                dots=np.zeros((h,w),np.uint8)
                cluster=np.asarray(ann['frecklesRight'])
                xlo,ylo=(cluster[:,:2]-cluster[:,2:]).min(axis=0)
                xhi,yhi=(cluster[:,:2]+cluster[:,2:]).max(axis=0)
                cv2.rectangle(dots,(xlo-27,ylo-9),(xhi+7,yhi+13),1,-1)
                dist=cv2.distanceTransform(1-dots,cv2.DIST_L2,5)
                mix=np.clip(1-dist/10,0,1);mix=mix*mix*(3-2*mix)
                field=field*(1-mix)+.68*mix
            protect|=((x-288)/21)**2+((y-343)/8)**2 < 1
        distance=cv2.distanceTransform((~protect).astype(np.uint8),cv2.DIST_L2,5)
        u=np.clip((distance-2)/8,0,1)
        if name=='right':
            # The upper freckle travels below the lid. In its full swept domain
            # the general 10-px eye cushion would shear it. Keep the actual eye
            # pixels fixed and let the adjacent cheek share the rigid field.
            # The rest of the cheek retains the soft eye falloff.
            u=np.maximum(u,mix*(~protect))
        yield name,np.rint(255*field*u*u*(3-2*u)).astype(np.uint8)


def matte(rgb,vis,fills,layer,composite,foreground_alpha,ann):
    h,w=vis.shape
    rgba=np.zeros((h,w,4),np.uint8)
    for name,_,mask,paint,_ in fills:
        if name==layer:
            rgba[mask,:3]=paint[mask]
            rgba[mask,3]=255
    if layer=='background':
        # Capture anti-aliased near-black specks in the visible background;
        # under the figure and behind the window it continues as plain black.
        rgba[:,:,3]=255
    rgba[vis,:3]=rgb[vis]
    rgba[vis,3]=255
    if layer!='background':
        # Reconstruct straight-edge colors against the already-composited
        # lower plate. Choose enough coverage to keep the recovered color in
        # gamut, retaining the neutral source under standard source-over.
        edge=vis & grow(~vis,1)
        desired=rgb[edge].astype(float)
        beneath=composite[edge].astype(float)
        delta=desired-beneath
        required=np.where(delta>=0,delta/np.maximum(255-beneath,1),-delta/np.maximum(beneath,1))
        a=np.ceil(255*np.clip(np.maximum(.78,required.max(axis=1)),0,1))
        straight=np.rint(np.clip(beneath+delta*255/a[:,None],0,255))
        premult=np.rint(straight*a[:,None]/255)
        legacy=np.rint(beneath*(255-a[:,None])/255)+premult
        # Coverage of opaque interior pixels cannot depend on the black
        # background. Also avoid losing a neutral channel to browser-side
        # premultiplication when partial coverage cannot round-trip exactly.
        opaque=(foreground_alpha[edge] < 255) | np.any(legacy!=desired,axis=1)
        straight[opaque]=desired[opaque]; a[opaque]=255
        rgba[edge,:3]=straight.astype(np.uint8)
        rgba[edge,3]=a.astype(np.uint8)
    if layer.startswith('cheek') or layer.startswith('fingers'):
        if layer.startswith('cheek'):
            distance=cv2.distanceTransform(vis.astype(np.uint8),cv2.DIST_L2,5)
            zone=vis & (distance<10)
            if layer=='cheekRight':
                yy,xx=np.mgrid[:h,:w]
                for fx,fy,rad in ann['frecklesRight']:
                    zone &= (xx-fx)**2+(yy-fy)**2 > (rad+3)**2
            q=np.clip(distance[zone]/10,0,1)
            preferred=q*q*(3-2*q)
        else:
            # Keep the ambient shadow on the finger plate, but do not carry
            # strips of nearly identical opaque sill material with the fingers.
            yy=np.arange(h)[:,None]
            zone=vis & (yy>=ann['sillY']) & (rgb.max(axis=2)<150)
            preferred=np.full(int(zone.sum()),.04)
        base=composite[zone].astype(float)
        target=rgb[zone].astype(float)
        delta=target-base
        minimum=np.where(delta>=0,delta/np.maximum(255-base,1),-delta/np.maximum(base,1)).max(axis=1)
        first=np.ceil(255*np.maximum(preferred,minimum)).clip(1,255).astype(int)
        equal=np.all(delta==0,axis=1)
        chosen=np.zeros(len(first),bool)
        straight=target.copy(); alpha=np.full(len(first),255)
        # Find a representable straight-alpha pixel in the two 8-bit rounding
        # paths used by CPU source-over and a premultiplied browser canvas.
        for step in [0,1,2,4,8,16,32,64,128,255]:
            a=np.minimum(255,first+step)[:,None]
            color=np.rint(np.clip(base+delta*255/a,0,255))
            cpu=np.rint((color*a+base*(255-a))/255)
            browser=np.rint(color*a/255)+np.rint(base*(255-a)/255)
            use=~chosen & np.all(cpu==target,axis=1) & np.all(browser==target,axis=1)
            straight[use]=color[use]; alpha[use]=a[use,0]; chosen|=use
        straight[equal]=0;alpha[equal]=0
        rgba[zone,:3]=straight.astype(np.uint8)
        rgba[zone,3]=alpha.astype(np.uint8)
    return rgba


def generate(source,annotations,destination):
    ann=json.loads(annotations.read_text())
    if hashlib.sha256(source.read_bytes()).hexdigest()!=ann['sourceSHA256']:
        raise ValueError('annotation source hash mismatch; annotate the new portrait first')
    rgb=np.array(Image.open(source).convert('RGB'))
    h,w=rgb.shape[:2]
    if [w,h]!=ann['canvas']:
        raise ValueError('annotation canvas differs from source')
    vis=segment(rgb,ann)
    fills=build_fills(rgb,vis,ann)
    destination.mkdir(parents=True,exist_ok=True)
    manifest={'schema':'luis.window-layers.v1','characterId':ann['character'],
              'canvas':{'width':w,'height':h},'source':'../'+source.name,
              'sourceSHA256':ann['sourceSHA256'],'anchors':ann['anchors'],
              'layers':[],'weights':{},'fills':[]}
    for layer,occ,mask,_,method in fills:
        file='fill-'+layer+'-under-'+occ+'.png'
        Image.fromarray(mask.astype(np.uint8)*255).save(destination/file)
        manifest['fills'].append({'layer':layer,'occluder':occ,'mask':file,'method':method,'pixels':int(mask.sum())})
    for name,field in weights(vis,ann):
        file='weight-'+name+'.png'
        Image.fromarray(field).save(destination/file)
        manifest['weights'][name]=file
    composite=np.zeros_like(rgb)
    foreground_alpha=np.zeros((h,w),np.uint8)
    for layer in LABELS:
        if not vis[layer].any(): raise ValueError('empty visible plate: '+layer)
        plate=matte(rgb,vis[layer],fills,layer,composite,foreground_alpha,ann)
        alpha=plate[:,:,3:].astype(float)/255
        composite=np.rint(plate[:,:,:3]*alpha+composite*(1-alpha)).astype(np.uint8)
        if layer!='background':
            foreground_alpha=np.rint(plate[:,:,3]+foreground_alpha*(1-alpha[:,:,0])).astype(np.uint8)
        file=layer+'.png'
        Image.fromarray(plate).save(destination/file)
        item={'id':layer,'file':file,'role':'movable' if layer in DRIVERS else 'fixed','visiblePixels':int(vis[layer].sum())}
        if layer in DRIVERS:item['driver']=DRIVERS[layer]
        manifest['layers'].append(item)
    error=np.abs(rgb.astype(int)-composite.astype(int))
    if error.max()>2:
        raise ValueError('neutral stack does not reconstruct source: max channel error '+str(error.max()))
    # Publish the manifest after the referenced files, so new readers only
    # encounter complete first-time builds. Keep unrelated outputs untouched.
    (destination/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
    print(f'{len(LABELS)} plates, {len(fills)} fill masks, 3 fields. Neutral max error {error.max()}, MAE {error.mean():.5f}')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,default=DEFAULT_SOURCE)
    parser.add_argument('--annotations',type=Path,default=HERE/'apricot-annotations.json')
    parser.add_argument('--output',type=Path,default=DEFAULT_SOURCE.parent/'layers')
    args=parser.parse_args()
    generate(args.source,args.annotations,args.output)
