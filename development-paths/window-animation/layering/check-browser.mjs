// Run against the actual workbench. All ROIs here were marked on the 570×475
// apricot portrait independently of the exported weights, alpha and fill masks.
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const evidenceDir=new URL('./tests/',import.meta.url);
const types={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.png':'image/png','.json':'application/json','.css':'text/css'};
const served=new Map(); // One consistent set of input bytes per run, including the signature pass.
const server=createServer(async(req,res)=>{
  try {
    const relative=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    let file=path.resolve(root,'.'+relative);
    if (relative.endsWith('/')) file=path.join(file,'index.html');
    if (!file.startsWith(root)) throw new Error('Outside sample');
    res.setHeader('content-type',types[path.extname(file)] || 'application/octet-stream');
    if(!served.has(file))served.set(file,await readFile(file));
    res.end(served.get(file));
  } catch {res.statusCode=404;res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
  const page=await browser.newPage({viewport:{width:1250,height:900},reducedMotion:'reduce'});
  const pageErrors=[]; page.on('pageerror',error=>pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:'+server.address().port+'/layering/');
  await page.waitForFunction(()=>window.layerViewer?.manifest && document.querySelector('#actor')?.width===570);
  const result=await page.evaluate(async()=>{
    const viewer=window.layerViewer, m=viewer.manifest;
    const layerBase=new URL('../examples/apricot/layers/',location.href);
    const sourceUrl=new URL(m.source,layerBase);
    const sourceImage=await bitmap(sourceUrl);
    const {width:w,height:h}=sourceImage, count=w*h;
    if(w!==570 || h!==475) throw new Error('The independently labelled apricot ROIs require 570×475');
    const output=document.querySelector('#actor');
    const nctx=output.getContext('2d',{willReadFrequently:true});
    const capture=()=>nctx.getImageData(0,0,w,h).data;
    const make=()=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c};
    function raster(img){const c=make(),ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0);return ctx.getImageData(0,0,w,h).data}
    async function bitmap(url){const img=new Image();img.src=url;await img.decode();return img}
    const ref=raster(sourceImage);
    const files=new Map();
    async function getAsset(name){if(!files.has(name))files.set(name,await bitmap(new URL(name,layerBase)));return files.get(name)}
    const layerImgs=new Map();
    for(const l of m.layers)layerImgs.set(l.id,await getAsset(l.file));
    const fg=(offsets={},extra={})=>{viewer.render({offsets,hiddenLayers:['background'],...extra});return capture()};
    function region(desc) {
      const result=[];
      for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
        if(desc.some(([shape,...a])=>{
          if(shape==='rect')return x>=a[0]&&y>=a[1]&&x<a[2]&&y<a[3];
          if(shape==='ellipse')return ((x+.5-a[0])/a[2])**2+((y+.5-a[1])/a[3])**2<=1;
          let inside=false;
          for(let i=0,j=a.length-2;i<a.length;j=i,i+=2)
            if((a[i+1]>y+.5)!==(a[j+1]>y+.5) && x+.5<(a[j]-a[i])*(y+.5-a[i+1])/(a[j+1]-a[i+1])+a[i])inside=!inside;
          return inside;
        }))result.push(4*(y*w+x));
      }
      return result;
    }
    const marks={
      head:[['ellipse',257,115,59,52]],left:[['ellipse',221,331,30,19]],right:[['ellipse',356,331,30,19]],
      starInterior:[['ellipse',413,180,6,8]],
      eyeLeft:[['ellipse',227,278,17,20]],eyeRight:[['ellipse',351,278,17,20]],
      fingersLeft:[['poly',162,418,167,407,177,399,191,395,204,395,218,399,227,406,231,416,229,431,224,437,216,436,212,440,203,440,199,437,194,441,188,439,184,435,179,437,174,433,169,421]],
      fingersRight:[['poly',337,417,340,406,348,400,361,395,376,394,390,398,401,405,407,417,399,421,394,435,387,436,381,432,377,439,369,441,364,438,358,440,351,437,348,432,343,435,337,432]],
      sill:[['rect',0,419,158,475],['rect',234,419,334,475],['rect',410,419,570,475],['rect',0,443,570,475]],
      background:[['rect',0,0,570,16],['rect',0,18,42,405],['rect',531,18,570,405]],
      internal:[['ellipse',277,187,141,133],['ellipse',284,293,102,67],['ellipse',283,350,59,19]],
      softSkin:[['ellipse',220,331,18,12],['ellipse',355,331,18,12],['ellipse',282,359,35,14]]
    };
    const rois=Object.fromEntries(Object.entries(marks).map(([name,shapes])=>[name,region(shapes)]));
    const whole=Array.from({length:count},(_,i)=>4*i);
    function delta(a,b,indices) {
      let changed=0,over2=0,max=0;
      for(const i of indices){
        const d=Math.max(...[0,1,2,3].map(k=>Math.abs(a[i+k]-b[i+k])));
        if(d)changed++;if(d>2)over2++;if(d>max)max=d;
      }
      return {changed,over2,max};
    }
    function holes(a,b,indices){
      let newTransparency=0,newBlack=0;
      for(const i of indices){
        if(a[i+3]>=250 && b[i+3]<250)newTransparency++;
        if(Math.max(a[i],a[i+1],a[i+2])>=30 && Math.max(b[i],b[i+1],b[i+2])<=8 && b[i+3]>=250)newBlack++;
      }
      return {newTransparency,newBlack};
    }
    const metrics={}, sourceAnnotations={canvas:[w,h],coordinates:'top-left pixels; rect right/bottom exclusive',shapes:marks};
    const checks=[];
    function check(name,pass,detail){checks.push({name,pass:Boolean(pass),detail})}
    function setCapture(offsets={},extra={}) {viewer.render({offsets,...extra});return capture()}
    metrics.weights={};
    for(const [zone,file] of Object.entries(m.weights)){
      const field=raster(await getAsset(file));
      let nongray=0,transparent=0,positive=0,intermediate=0,max=0;
      for(const i of whole){
        if(field[i]!==field[i+1]||field[i]!==field[i+2])nongray++;
        if(field[i+3]!==255)transparent++;
        if(field[i])positive++;
        if(field[i]>0&&field[i]<255)intermediate++;
        max=Math.max(max,field[i]);
      }
      const [x,y]=m.anchors[zone];
      const anchorValue=field[4*(Math.round(y)*w+Math.round(x))];
      metrics.weights[zone]={nongray,transparent,positive,intermediate,max,anchorValue};
      check('graded grayscale weight and marked anchor '+zone,!nongray&&!transparent&&intermediate>0&&positive<count&&anchorValue>0,metrics.weights[zone]);
    }
    const neutral=setCapture(), neutralFG=fg();
    metrics.neutral=delta(ref,neutral,whole);
    check('neutral whole RGBA reconstructs source',metrics.neutral.changed===0,metrics.neutral);
    const alphaInside=rois.internal.filter(i=>neutralFG[i+3]<250).length;
    check('independent interior fully covered with background removed',alphaInside===0,{alphaBelow250:alphaInside});
    const bgAlpha=rois.background.filter(i=>neutralFG[i+3]!==0).length;
    check('hiding background exposes alpha in independently marked background',bgAlpha===0,{alphaAbove0:bgAlpha});
    const poses=[];
    const snapshots=new Map([['Neutral',neutral]]);
    const fillTargets=[...new Set(m.fills.map(f=>f.layer))];
    let maxFillExposure=null;
    for(const zone of ['head','left','right']) {
      let previous=null;
      // Consecutive right→left and down→up use the same renderer without an intervening reset.
      for(const direction of ['press','right','left','down','up','left-up','left-down','right-up','right-down']) {
        const [horizontal,vertical]=direction.split('-');
        const offsets=viewer.pose(zone,horizontal);
        if(vertical)offsets[zone][1]=viewer.pose(zone,vertical)[zone][1];
        const rgba=setCapture(offsets), active=delta(neutral,rgba,rois[zone]);
        const currentFG=fg(offsets);
        const voids=holes(neutralFG,currentFG,rois.internal),skinVoids=holes(neutralFG,currentFG,rois.softSkin);
        // The right cheek's red-brown freckles can move into an originally pale texel.
        // A low green channel alone is therefore valid. Flag only near-dark or cold material.
        const isPale=(a,i)=>a[i]>=180 && a[i+1]>=110 && a[i+2]>=85 && a[i]>=a[i+1];
        const isForeign=(a,i)=>(a[i]<135 && a[i+1]<110 && a[i+2]<100) || a[i+1]>a[i]+20 || a[i+2]>a[i]+20;
        const changedToNonSkin=rois.softSkin.filter(i=>isPale(neutralFG,i) && isForeign(currentFG,i)).length;
        const fixed={};
        for(const id of ['fingersLeft','fingersRight','sill','background','eyeLeft','eyeRight',...(zone==='left'?['right']:zone==='right'?['left']:[])]) {
          fixed[id]=delta(neutral,rgba,rois[id]).changed;
        }
        const noFill=fg(offsets,{disabledFills:fillTargets});
        const exposed=delta(currentFG,noFill,whole);
        const difference=previous?delta(previous,rgba,rois[zone]).over2:0;
        if(direction==='left'||direction==='up')check('opposite directions produce distinct '+zone+'/'+direction,difference>8,{difference});
        poses.push({zone,direction,offsets,active,fixed,voids,skinVoids,changedToNonSkin,relativeToPreviousOver2:difference,withoutFill:exposed});
        check('active area and fixed landmarks '+zone+'/'+direction,active.over2>8 && Object.values(fixed).every(n=>n===0),{localOver2:active.over2,fixed});
        check('foreground interior coverage '+zone+'/'+direction,voids.newTransparency===0 && voids.newBlack===0 && skinVoids.newTransparency===0 && skinVoids.newBlack===0 && changedToNonSkin===0,{voids,skinVoids,changedToNonSkin});
        if(!maxFillExposure || exposed.changed>maxFillExposure.changed)maxFillExposure={zone,direction,changed:exposed.changed,over2:exposed.over2,offsets};
        if(direction==='right')snapshots.set(zone+' / right',rgba);
        previous=rgba;
      }
      viewer.reset();
      const released=delta(ref,capture(),whole);
      check('reverse then reset to reference '+zone,released.changed===0,released);
    }
    // Independently marked in the neutral portrait: two lower marks (left→right)
    // and a third above them. Search only the right-cheek swept area. Saturation
    // excludes the dark hair outline and the green iris touching the outside edge.
    const sourceDots=[[356,318.5],[368,318.8],[371.8,311.4]];
    const frecklesBox=[325,294,385,339];
    function freckleComponents(a) {
      const [left,top,right,bottom]=frecklesBox, bw=right-left,bh=bottom-top;
      const selected=new Uint8Array(bw*bh);
      for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
        const i=4*(y*w+x), r=a[i],g=a[i+1],b=a[i+2];
        if(r>=145&&r<=210&&g>=48&&g<=111&&b>=18&&b<=82&&r-g>=84&&g-b>=17&&a[i+3]>=250) selected[(y-top)*bw+x-left]=1;
      }
      const groups=[];
      for(let k=0;k<selected.length;k++){
        if(!selected[k])continue;
        const stack=[k];selected[k]=0;let area=0,sx=0,sy=0,x0=right,x1=left,y0=bottom,y1=top;
        while(stack.length){
          const n=stack.pop(),x=n%bw,y=Math.floor(n/bw);
          const px=x+left,py=y+top;
          area++;sx+=px;sy+=py;x0=Math.min(x0,px);x1=Math.max(x1,px);y0=Math.min(y0,py);y1=Math.max(y1,py);
          for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
            const nx=x+dx,ny=y+dy;
            if(nx<0||ny<0||nx>=bw||ny>=bh)continue;
            const p=ny*bw+nx;
            if(selected[p]){selected[p]=0;stack.push(p)}
          }
        }
        if(area>=3)groups.push({xy:[sx/area,sy/area].map(v=>+v.toFixed(2)),area,width:x1-x0+1,height:y1-y0+1});
      }
      const upper=groups.toSorted((a,b)=>a.xy[1]-b.xy[1])[0];
      return upper?[...groups.filter(g=>g!==upper).sort((a,b)=>a.xy[0]-b.xy[0]),upper]:[];
    }
    const baseDots=freckleComponents(ref);
    const dxy=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
    const round=v=>+v.toFixed(2);
    function paleResidual(a,centres,coverage=[]){
      return centres.map(([cx,cy])=>{
        const ring=[],core=[];
        for(let y=Math.floor(cy-6);y<=cy+6;y++)for(let x=Math.floor(cx-6);x<=cx+6;x++){
          const d=Math.hypot(x-cx,y-cy),i=(y*w+x)*4;
          if(coverage.some(c=>dxy(c,[x,y])<3.4))continue;
          const lum=.2*a[i]+.6*a[i+1]+.2*a[i+2];
          if(d<=1.85)core.push(lum);
          if(d>=3.9&&d<=5.9)ring.push(lum);
        }
        if(core.length<6||ring.length<12)return null; // Current pigment overlaps this old support.
        ring.sort((a,b)=>a-b);
        return round(ring[Math.floor(.55*ring.length)]-core.reduce((s,v)=>s+v,0)/core.length);
      });
    }
    const threshold=14; // ~12% of these dots' neutral local luminance contrast.
    check('source contains three compact freckles at independently marked positions',
      baseDots.length===3&&baseDots.every((g,i)=>dxy(g.xy,sourceDots[i])<1.2),{baseDots,sourceDots,frecklesBox});
    const bare=setCapture({}, {hiddenLayers:['cheekRight']});
    const baseContrast=paleResidual(ref,sourceDots),undercoatContrast=paleResidual(bare,sourceDots);
    check('skin under right-cheek plate contains no ghost of the original three freckles',
      undercoatContrast.every(v=>v!==null&&v<=threshold),{localLuminanceDrop:undercoatContrast,threshold,neutralContrast:baseContrast});
    const track=[];
    for(const {zone,direction,offsets} of poses.filter(p=>p.zone==='right')){
      const actual=setCapture(offsets),dots=freckleComponents(actual);
      const deltaXY=dots.length===3&&baseDots.length===3?dots.map((g,i)=>g.xy.map((v,k)=>round(v-baseDots[i].xy[k]))):[];
      const ratios=deltaXY.map((_,i)=>round(dots[i].area/baseDots[i].area));
      let spread=0;
      for(const a of deltaXY)for(const b of deltaXY)spread=Math.max(spread,dxy(a,b));
      const oldSiteContrast=paleResidual(actual,sourceDots,dots.map(d=>d.xy));
      const intact=dots.length===3 && ratios.length===3 && ratios.every(r=>r>=.55&&r<=1.55) &&
        dots.every(g=>Math.max(g.width/g.height,g.height/g.width)<=1.8);
      const inward=offsets.right[0] > -25 || deltaXY.every(([dx])=>dx<-8);
      const record={direction,offset:offsets.right,dots,deltaXY,areaRatios:ratios,maxDisplacementDifference:round(spread),oldSiteContrast};
      track.push(record);
      check('three coherent freckles without pale copies '+direction,intact&&inward&&spread<=2.5 &&
        oldSiteContrast.every(v=>v===null||v<=threshold),record);
    }
    metrics.freckles={sourceDots,frecklesBox,baseDots,neutralContrast:baseContrast,undercoatContrast,track,
      thresholds:{minCorePixels:3,areaRatio:[.55,1.55],maxShapeRatio:1.8,maxVectorSpread:2.5,ghostContrast:threshold},
      method:'8-connected dark pigment cores, independent neutral locations, old core luminance vs local ring after excluding current marks. Null means occluded by a moving dot.'};
    // This ghost is pale enough to leave the three dark cores intact. It exercises
    // the separate old-site residual check, rather than merely counting deep dots.
    const inwardPose=poses.find(p=>p.zone==='right'&&p.direction==='left');
    const shiftedDots=setCapture(inwardPose.offsets), contaminated=new Uint8ClampedArray(shiftedDots);
    for(let y=305;y<325;y++)for(let x=350;x<380;x++)if(sourceDots.some(v=>dxy(v,[x,y])<=2.4)){
      const i=(y*w+x)*4;
      for(let k=0;k<3;k++)contaminated[i+k]=.75*shiftedDots[i+k]+.25*ref[i+k];
    }
    const counted=freckleComponents(contaminated),ghostScore=paleResidual(contaminated,sourceDots,counted.map(g=>g.xy));
    check('detect injected 25% pale freckle copies even with three dark cores',
      counted.length===3 && ghostScore.some(v=>v!==null&&v>threshold),{darkCores:counted.length,oldSiteContrast:ghostScore,threshold});
    const wiped=new Uint8ClampedArray(shiftedDots);
    const upper=freckleComponents(shiftedDots).at(-1);
    if(!upper)throw Error('Expected at least one freckle to inject deletion');
    const skinSamples=[[],[],[]];
    for(let yy=Math.floor(upper.xy[1]-7);yy<=upper.xy[1]+7;yy++)for(let xx=Math.floor(upper.xy[0]-7);xx<=upper.xy[0]+7;xx++){
      const d=dxy(upper.xy,[xx,yy]),j=(yy*w+xx)*4;
      if(d<4||d>7||shiftedDots[j]<215)continue;
      for(let k=0;k<3;k++)skinSamples[k].push(shiftedDots[j+k]);
    }
    const sampleColour=skinSamples.map(values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)]);
    for(let yy=Math.floor(upper.xy[1]-4);yy<=upper.xy[1]+4;yy++)for(let xx=Math.floor(upper.xy[0]-4);xx<=upper.xy[0]+4;xx++){
      if(dxy(upper.xy,[xx,yy])>4)continue;
      const j=(yy*w+xx)*4;
      for(let k=0;k<3;k++)wiped[j+k]=sampleColour[k];
    }
    const afterWipe=freckleComponents(wiped);
    check('detect simulated removal of upper mark',afterWipe.length===2,{remainingDarkCores:afterWipe.length});
    const plate=document.createElement('canvas');plate.width=1010;plate.height=457;
    const pc=plate.getContext('2d');pc.fillStyle='#f7f7f4';pc.fillRect(0,0,plate.width,plate.height);
    pc.fillStyle='#26343f';pc.font='bold 23px sans-serif';pc.fillText('右颊三枚雀斑 · 局部放大',18,30);
    pc.font='15px sans-serif';pc.fillText('同一裁片，最近邻放大三倍。底行后两格为人为注入的故障。',18,54);
    const crops=[['中性母版',ref],['右颊向面心',shiftedDots],
      ['右颊向左上',setCapture(poses.find(p=>p.zone==='right'&&p.direction==='left-up').offsets)],
      ['右颊向上',setCapture(poses.find(p=>p.zone==='right'&&p.direction==='up').offsets)],
      ['右颊向右上',setCapture(poses.find(p=>p.zone==='right'&&p.direction==='right-up').offsets)],
      ['剥开右颊片',bare],['注入 25% 浅残斑',contaminated],['擦掉上方一枚',wiped]];
    crops.forEach(([label,data],n)=>{
      const cc=make();cc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data),w,h),0,0);
      const xx=18+n%4*248,yy=70+Math.floor(n/4)*189;pc.imageSmoothingEnabled=false;
      pc.drawImage(cc,315,291,77,51,xx,yy,231,153);
      pc.font='16px sans-serif';pc.fillText(label,xx,yy+175);
    });
    metrics.poses=poses; metrics.maxFillExposure=maxFillExposure;
    // The neutral baseline may already expose part of a supplement. Count pixels that
    // become observable only during the tested movement, in a foreground-only render.
    const neutralWithout=fg({}, {disabledFills:fillTargets});
    const newlyExposed=[];
    function md(a,b,i){return Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]),Math.abs(a[i+3]-b[i+3]))}
    const perTarget={};
    for(const target of fillTargets){
      let best={pixels:0,zone:null,direction:null};
      const neutralWithoutTarget=fg({}, {disabledFills:[target]});
      for(const {zone,direction,offsets} of poses){
        const on=fg(offsets),off=fg(offsets,{disabledFills:[target]});
        let pixels=0;
        for(const i of whole)if(md(on,off,i)>2&&md(neutralFG,neutralWithoutTarget,i)<=2)pixels++;
        if(pixels>best.pixels)best={pixels,zone,direction};
      }
      perTarget[target]=best;
    }
    for(const {zone,direction,offsets} of poses){
      const on=fg(offsets),off=fg(offsets,{disabledFills:fillTargets});
      let pixels=0,newHoles=0;
      for(const i of whole) {
        if(md(on,off,i)>2 && md(neutralFG,neutralWithout,i)<=2)pixels++;
        if(on[i+3]>=250 && off[i+3]<250 && neutralWithout[i+3]>=250)newHoles++;
      }
      newlyExposed.push({zone,direction,pixels,newAlphaHolesWithoutFill:newHoles});
    }
    metrics.motionOnlyFillExposure={perTarget,allTargets:newlyExposed};
    check('a physical test pose newly exposes a supplement by at least 3 levels',newlyExposed.some(s=>s.pixels>0),newlyExposed);
    // Inspect each declared fill on its actual underlayer, with all covering artwork
    // hidden. Mask texels, independently loaded occluder alpha, and removed-fill alpha
    // are evaluated separately. A standalone opaque black background cannot satisfy it.
    metrics.peeledFills=[];
    for(const fill of m.fills){
      const mask=raster(await getAsset(fill.mask)), target=fill.layer;
      const occluders=[fill.occluder].flat().filter(id=>layerImgs.has(id));
      const occluderAlphas=occluders.map(id=>raster(layerImgs.get(id)));
      const on=setCapture({}, {view:'layer',selected:target});
      const off=setCapture({}, {view:'layer',selected:target,disabledFills:[target]});
      let marked=0,opaque=0,underOccluder=0,coloured=0,disabledAlphaZero=0;
      for(const i of whole){
        if(mask[i]<128 || mask[i+3]<128)continue;
        marked++;
        if(on[i+3]>=250)opaque++;
        if(occluderAlphas.some(a=>a[i+3]>=250))underOccluder++;
        if(Math.max(on[i],on[i+1],on[i+2])>8 && on[i+3]>=250)coloured++;
        if(off[i+3]===0)disabledAlphaZero++;
      }
      const record={target,occluder:fill.occluder,mask:fill.mask,marked,opaque,underOccluder,coloured,disabledAlphaZero};
      metrics.peeledFills.push(record);
      check('peeled fill contains real RGBA '+fill.mask,marked>0 && opaque===marked &&
        coloured>0 && disabledAlphaZero===marked && underOccluder>0,record);
    }
    // Peel both hands. The same-scanline sill on either side of each hand is a local
    // reference for the occluded material; the finger pixels in the source cannot be.
    const rail=setCapture({}, {view:'layer',selected:'sill'});
    function railResidual(left,right,img=rail){
      const differences=[];
      for(let y=419;y<442;y++){
        const average=x=>[0,1,2].map(k=>{
          let n=0;for(let dx=-3;dx<=3;dx++)n+=img[4*(y*w+x+dx)+k];return n/7;
        });
        const lo=average(left-6),hi=average(right+6);
        for(let x=left;x<=right;x++){
          const t=(x-left+6)/(right-left+12),i=4*(y*w+x);
          const d=Math.max(...lo.map((v,k)=>Math.abs(v*(1-t)+hi[k]*t-img[i+k])));
          differences.push(d);
        }
      }
      differences.sort((a,b)=>a-b);
      return {pixels:differences.length,p99:+differences[Math.floor(.99*differences.length)].toFixed(2),
        max:+differences.at(-1).toFixed(2),over16:differences.filter(v=>v>16).length};
    }
    const railControl=railResidual(255,313);
    const cutoff=Math.max(16,Math.ceil(railControl.max)+2);
    metrics.railBehindHands={control:railControl,cutoff,left:railResidual(158,231),right:railResidual(335,407)};
    for(const side of ['left','right']){
      const residual=metrics.railBehindHands[side];
      check('peeled sill has no hand-shaped high-contrast residue '+side,
        residual.max<=cutoff,{...residual,cutoff,unoccludedControl:railControl});
    }
    const ghost=new Uint8ClampedArray(rail);
    for(const i of [...rois.fingersLeft,...rois.fingersRight]){
      if(Math.floor(i/(4*w))<419)continue;
      for(let channel=0;channel<3;channel++)ghost[i+channel]=.75*rail[i+channel]+.25*ref[i+channel];
    }
    const ghostLeft=railResidual(158,231,ghost),ghostRight=railResidual(335,407,ghost);
    check('detect artificial 25% finger pigment copied into hidden sill',ghostLeft.max>cutoff&&ghostRight.max>cutoff,{cutoff,left:ghostLeft,right:ghostRight});
    const hide=['frontHair','copperFringe','starClip'];
    snapshots.set('剥开额发和星夹',setCapture({}, {hiddenLayers:hide}));
    const peeled=fg({}, {hiddenLayers:[...hide,'background']});
    const starHole=rois.starInterior.filter(i=>peeled[i+3]<250||Math.max(peeled[i],peeled[i+1],peeled[i+2])<=8).length;
    check('joint peel reveals coloured opaque back hair under star',starHole===0,{insideStar:rois.starInterior.length,uncoveredOrBlack:starHole});
    const maxExposure=newlyExposed.reduce((a,b)=>a.pixels>b.pixels?a:b);
    const maxPose=poses.find(p=>p.zone===maxExposure.zone&&p.direction===maxExposure.direction);
    const good=fg(maxPose.offsets),bad=fg(maxPose.offsets,{disabledFills:fillTargets});
    snapshots.set('运动中开启补底',good);
    snapshots.set('同姿态关闭补底',bad);
    const heat=new Uint8ClampedArray(count*4);
    for(const i of whole){
      const d=md(good,bad,i);
      const s=(good[i]+good[i+1]+good[i+2])/3*.3;
      heat.set(d>2?[255,108,61,255]:[s,s,s,255],i);
    }
    snapshots.set('补底开关差异（橙）',heat);
    // Fault injection: rebuild the exact production z order from the viewer's actual
    // rendered layers, then translate just one fixed layer. Zero shifts are a control.
    function shifted(offsets,id,dx,dy){
      const test=make(),ctx=test.getContext('2d',{willReadFrequently:true});
      for(const layer of m.layers){
        viewer.render({offsets,view:'layer',selected:layer.id});
        ctx.drawImage(output,layer.id===id?dx:0,layer.id===id?dy:0);
      }
      return ctx.getImageData(0,0,w,h).data;
    }
    const off=poses.find(p=>p.zone==='left'&&p.direction==='right').offsets;
    const correct=setCapture(off);
    const control=shifted(off,'',0,0), controlDiff=delta(correct,control,whole);
    check('fault harness unmodified composition matches viewer',controlDiff.changed===0,controlDiff);
    metrics.fixedLayerFaults={};
    for(const [name,target,dx,dy] of [['sill','sill',0,-5],['fingersLeft','fingersLeft',-6,0],['fingersRight','fingersRight',6,0]]){
      const faulty=shifted(off,target,dx,dy);
      const found=delta(correct,faulty,rois[name]);
      metrics.fixedLayerFaults[name]={injectedOffset:[dx,dy],...found};
      check('detect injected fixed layer movement '+name,found.over2>10,found);
    }
    viewer.reset();
    const board=document.createElement('canvas');board.width=1240;board.height=610;
    const ctx=board.getContext('2d');
    ctx.fillStyle='#f7f7f4';ctx.fillRect(0,0,1240,610);
    ctx.fillStyle='#202e39';ctx.font='bold 24px sans-serif';ctx.fillText('杏 · 分层像素检查',20,32);
    ctx.font='16px sans-serif';ctx.fillText('下排对照取实际运动中新出现补底差异最多的一帧。透明处使用棋盘格。',20,57);
    const names=['中性合成','头部向右极限','屏左脸向右极限','屏右脸向右极限'];
    let cell=0;
    for(const [title,rgba] of snapshots){
      const x=20+cell%4*306,y=70+Math.floor(cell/4)*267;
      const c=make(),a=c.getContext('2d');a.putImageData(new ImageData(new Uint8ClampedArray(rgba),w,h),0,0);
      ctx.fillStyle='#eceef0';ctx.fillRect(x,y,285,237.5);
      for(let yy=0;yy<237;yy+=10)for(let xx=0;xx<285;xx+=10)if((xx+yy)%20===0){ctx.fillStyle='#c1c6c8';ctx.fillRect(x+xx,y+yy,Math.min(10,285-xx),Math.min(10,237.5-yy));}
      ctx.drawImage(c,x,y,285,237.5);
      ctx.fillStyle='#26343f';ctx.font='15px sans-serif';ctx.fillText(names[cell] || title,x,y+257);
      cell++;
    }
    async function sha(bytes){const hash=await crypto.subtle.digest('SHA-256',bytes);return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')}
    const assetFiles=[...new Set([...m.layers.map(l=>l.file),...Object.values(m.weights),...m.fills.map(f=>f.mask),m.source,'manifest.json'])].sort();
    const signatures={};
    for(const name of assetFiles)signatures[name]=await sha(await (await fetch(new URL(name,layerBase))).arrayBuffer());
    return {sourceAnnotations,thresholds:{fixed:'any change in RGBA',sillPeel:'RGB residual against interpolation of same-row banks; ceiling is max(16, unoccluded control maximum rounded up plus 2)',skin:'pale reference turning into near-dark material or green/blue more than 20 above red; moving warm freckles remain valid',active:'more than 8 ROI pixels with channel delta >2',alphaHole:'foreground alpha drops from >=250 to <250',blackHole:'opaque texel with source maxRGB >=30 changing to maxRGB <=8',fillExposure:'same pose on/off delta >2 in any RGBA component, discounted if already visible at neutral'},signatures,metrics,checks,board:board.toDataURL('image/png').split(',')[1],frecklePlate:plate.toDataURL('image/png').split(',')[1]};
  });
  // Exercise the pointer-to-canvas path as well as the renderer API. Wait for actual
  // release instead of inferring it from pointerup.
  await page.evaluate(()=>window.layerViewer.reset());
  const readState=(x,y)=>page.evaluate(async([x,y])=>{
    const c=document.querySelector('#actor'),ctx=c.getContext('2d');
    const raw=ctx.getImageData(0,0,c.width,c.height).data;
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',raw));
    return {offsets:window.layerViewer.offsets,sha:Array.from(digest,v=>v.toString(16).padStart(2,'0')).join(''),
      patch:Array.from(ctx.getImageData(x-4,y-4,8,8).data)};
  },[x,y]);
  const box=await page.locator('#actor').boundingBox();
  for(const [zone,u,v,px,py] of [['head',.5,.17,274,147],['left',.135,.62,222,330],['right',.865,.62,356,330]]){
    const start=await readState(px,py);
    const x=box.x+box.width*u,y=box.y+box.height*v,step=box.width*.09;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+step,y);
    const drag=await readState(px,py);
    await page.mouse.move(x-step,y);
    const reverse=await readState(px,py);
    await page.mouse.up();
    await page.waitForFunction(()=>Object.values(window.layerViewer.offsets).every(v=>v[0]===0 && v[1]===0));
    const released=await readState(px,py);
    const changed=drag.patch.filter((v,i)=>v!==reverse.patch[i]).length;
    const pointer={forward:drag.offsets[zone],reverse:reverse.offsets[zone],changedChannelsAfterReversal:changed,
      sameWholeRGBAShaAfterRelease:start.sha===released.sha,releaseSHA:released.sha};
    result.checks.push({name:'real pointer forward, reverse, release '+zone,
      pass:pointer.forward[0]>pointer.reverse[0] && changed>0 && pointer.sameWholeRGBAShaAfterRelease,detail:pointer});
  }
  result.checks.push({name:'no uncaught page errors',pass:pageErrors.length===0,detail:pageErrors});
  const {board,frecklePlate,...report}=result;
  report.browser=browser.version();report.passed=report.checks.filter(c=>c.pass).length;report.total=report.checks.length;
  report.limits=['One apricot asset and desktop Chromium; no physical screen or human blind review.',
    'Masks establish the presence and exposure of authored fill pixels. They cannot recover unknown original artwork or prove aesthetic naturalness.',
    'Background removal and marked foreground ROIs distinguish internal holes from intentional transparency at the outer silhouette.'];
  if(process.argv.includes('--write')){
    await writeFile(new URL('evidence.json',evidenceDir),JSON.stringify(report,null,2)+'\n');
    await writeFile(new URL('comparison.png',evidenceDir),Buffer.from(board,'base64'));
    await writeFile(new URL('freckles.png',evidenceDir),Buffer.from(frecklePlate,'base64'));
  }
  console.log(JSON.stringify({passed:report.passed,total:report.total,failures:report.checks.filter(c=>!c.pass)},null,2));
  if(report.passed!==report.total)process.exitCode=1;
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve))}
