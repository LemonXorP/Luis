import {createGpuPainter} from './gpu-renderer.mjs';
import {createBodyMesh,skinBodyVertices} from './body-rig.mjs';
import {createBodyPainter,prepareBackground} from './body-renderer.mjs';
import {createFaceResponse} from './expression.mjs';
import {createLockMeshes} from './hair-motion.mjs';
import {HEIGHT, WIDTH, createSkinMesh, skinVertices, solvePose, zones} from './rig.mjs';

const manifestURL = new URL('../examples/apricot/layers/manifest.json', import.meta.url);
const portraitURL = new URL('./reference-skin/', import.meta.url);
const makeCanvas = () => Object.assign(document.createElement('canvas'), {width:WIDTH,height:HEIGHT});
const readContext = canvas => canvas.getContext('2d',{willReadFrequently:true});

async function readTexture(relative, base) {
  const img = new Image();
  img.src = new URL(relative,base).href;
  try { await img.decode(); } catch { throw Error('角色图层载入失败 · '+relative); }
  if (img.naturalWidth!==WIDTH || img.naturalHeight!==HEIGHT) throw Error('角色图层画幅不一致 · '+relative);
  return img;
}

function fieldFromImage(img) {
  const ctx=readContext(makeCanvas());
  ctx.drawImage(img,0,0);
  const rgba=ctx.getImageData(0,0,WIDTH,HEIGHT).data, values=new Uint8Array(WIDTH*HEIGHT);
  let left=WIDTH, right=-1, top=HEIGHT, bottom=-1;
  for (let p=0;p<values.length;p++) {
    const weight=Math.round(rgba[4*p]*rgba[4*p+3]/255);
    values[p]=weight;
    if (!weight) continue;
    const x=p%WIDTH,y=Math.floor(p/WIDTH);
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  if (right<left) throw Error('骨骼蒙皮权重图为空');
  return {values,left,right,top,bottom};
}

// Rasterize the *posed* triangle and interpolate its rest UV from barycentric coordinates.
// The fixed ring around each mesh makes this a bounded replacement in the material texture.
function remap(mesh, vertices) {
  const [left,top,right,bottom]=mesh.bounds, width=right-left;
  const count=width*(bottom-top), sx=new Float32Array(count), sy=new Float32Array(count);
  sx.fill(-1);
  const {indices,rest}=mesh;
  for (let k=0;k<indices.length;k+=3) {
    const a=indices[k]*2, b=indices[k+1]*2, c=indices[k+2]*2;
    const ax=vertices[a], ay=vertices[a+1];
    const bx=vertices[b], by=vertices[b+1], cx=vertices[c], cy=vertices[c+1];
    if (ax===rest[a] && ay===rest[a+1] && bx===rest[b] && by===rest[b+1] &&
        cx===rest[c] && cy===rest[c+1]) continue;
    const abx=bx-ax, aby=by-ay, acx=cx-ax, acy=cy-ay;
    const det=abx*acy-aby*acx;
    if (!(det>0)) throw Error('骨骼网格翻折 · '+mesh.zone);
    const xmin=Math.max(left,Math.ceil(Math.min(ax,bx,cx)-.5));
    const xmax=Math.min(right-1,Math.floor(Math.max(ax,bx,cx)-.5));
    const ymin=Math.max(top,Math.ceil(Math.min(ay,by,cy)-.5));
    const ymax=Math.min(bottom-1,Math.floor(Math.max(ay,by,cy)-.5));
    const ub=rest[b]-rest[a], vb=rest[b+1]-rest[a+1], uc=rest[c]-rest[a], vc=rest[c+1]-rest[a+1];
    for (let y=ymin;y<=ymax;y++) {
      const offY=y+.5-ay;
      for (let x=xmin;x<=xmax;x++) {
        const offX=x+.5-ax;
        const u=(offX*acy-offY*acx)/det, v=(abx*offY-aby*offX)/det;
        if (u<-.000001 || v<-.000001 || u+v>1.000001) continue;
        const p=(y-top)*width+x-left;
        sx[p]=rest[a]+u*ub+v*uc-.5;
        sy[p]=rest[a+1]+u*vb+v*vc-.5;
      }
    }
  }
  return {left,top,width,sx,sy};
}

// Straight RGBA in ImageData must be interpolated in premultiplied-alpha space.
function sample(src,x,y,dst,d) {
  const ix=Math.floor(x), iy=Math.floor(y);
  const a=(iy*WIDTH+ix)*4,b=a+4,c=a+WIDTH*4,e=c+4;
  const fx=x-ix,fy=y-iy;
  const w00=(1-fx)*(1-fy)*src[a+3], w10=fx*(1-fy)*src[b+3];
  const w01=(1-fx)*fy*src[c+3], w11=fx*fy*src[e+3];
  const alpha=w00+w10+w01+w11;
  dst[d+3]=alpha;
  if (!alpha) {dst[d]=dst[d+1]=dst[d+2]=0;return;}
  for (let i=0;i<3;i++) dst[d+i]=(src[a+i]*w00+src[b+i]*w10+src[c+i]*w01+src[e+i]*w11)/alpha;
}

function bindMaterial(layer, meshes, zonesForLayer) {
  if (!zonesForLayer.length) return {image:layer.image,zones:[]};
  const bounds=meshes.filter(mesh=>zonesForLayer.includes(mesh.zone)).map(mesh=>mesh.bounds);
  const left=Math.min(...bounds.map(b=>b[0])),top=Math.min(...bounds.map(b=>b[1]));
  const right=Math.max(...bounds.map(b=>b[2])),bottom=Math.max(...bounds.map(b=>b[3]));
  const raster=makeCanvas(),ctx=readContext(raster);
  ctx.drawImage(layer.image,0,0);
  const src=ctx.getImageData(0,0,WIDTH,HEIGHT).data;
  const original=ctx.getImageData(left,top,right-left,bottom-top);
  const patch=ctx.createImageData(original.width,original.height);
  return {image:layer.image,zones:zonesForLayer,skin(maps) {
    patch.data.set(original.data);
    const active=zonesForLayer.flatMap(zone=>maps.has(zone)?[maps.get(zone)]:[]);
    if (!active.length) return layer.image;
    if (active.length===1) {
      const map=active[0],dx=map.left-left,dy=map.top-top;
      for (let i=0;i<map.sx.length;i++) {
        if (map.sx[i]<0) continue;
        const x=i%map.width+dx,y=Math.floor(i/map.width)+dy;
        sample(src,map.sx[i],map.sy[i],patch.data,4*(y*patch.width+x));
      }
    } else {
      // Add inverse displacements when the upper and side locks share a mesh
      // cell; sample the original pigment once to avoid a hard UV boundary.
      const dx=new Float32Array(patch.width*patch.height),dy=new Float32Array(dx.length);
      for(const map of active) for(let i=0;i<map.sx.length;i++) {
        if(map.sx[i]<0) continue;
        const x=map.left+i%map.width,y=map.top+Math.floor(i/map.width);
        const q=(y-top)*patch.width+x-left;
        dx[q]+=map.sx[i]-x; dy[q]+=map.sy[i]-y;
      }
      for(let i=0;i<dx.length;i++) if(dx[i]||dy[i]) {
        const x=left+i%patch.width,y=top+Math.floor(i/patch.width);
        sample(src,x+dx[i],y+dy[i],patch.data,4*i);
      }
    }
    ctx.putImageData(patch,left,top);
    return raster;
  }};
}

export async function createSkeletalRenderer(canvas,{backend='auto',prewarm=true}={}) {
  const res=await fetch(manifestURL);
  if (!res.ok) throw Error('角色骨骼图层清单读取失败 · '+res.status);
  const manifest=await res.json();
  if (manifest.schema!=='luis.window-layers.v1' || manifest.canvas.width!==WIDTH || manifest.canvas.height!==HEIGHT)
    throw Error('骨骼和原画坐标系不匹配');
  const [neutral,layers,weights,stage,rear,face,front,lashes,shadow,blinkSkin]=await Promise.all([
    readTexture('neutral.png',portraitURL),
    Promise.all(manifest.layers.map(async layer=>({...layer,image:await readTexture(layer.file,portraitURL)}))),
    Promise.all(zones.map(zone=>readTexture(manifest.weights[zone],manifestURL).then(fieldFromImage))),
    ...['stage','rear','face','front','lashes','shadow'].map(name=>readTexture('hair-'+name+'.png',portraitURL)),
    readTexture('blink-skin.png',portraitURL),
  ]);
  canvas.width=WIDTH; canvas.height=HEIGHT;
  const display=canvas.getContext('2d');
  if (!display) throw Error('设备无法创建骨骼画布');
  const base=makeCanvas(), ctx=readContext(base);
  const bodyMesh=createBodyMesh(WIDTH,HEIGHT);
  for (const {id,image} of layers) if (id==='background'||id==='sill') ctx.drawImage(image,0,0);
  const background=ctx.getImageData(0,0,WIDTH,HEIGHT).data;
  ctx.clearRect(0,0,WIDTH,HEIGHT);
  for (const {id,image} of layers) if (id!=='background' && id!=='sill') ctx.drawImage(image,0,0);
  const foreground=ctx.getImageData(0,0,WIDTH,HEIGHT).data;
  const coverage=prepareBackground(foreground,background,WIDTH,HEIGHT);
  const paintBody=createBodyPainter(display,WIDTH,HEIGHT,bodyMesh,coverage,background);
  const deformBody=pose=>skinBodyVertices(bodyMesh,pose);
  const drawFace=createFaceResponse(face,layers,blinkSkin);
  const meshes=[...zones.map((zone,i)=>createSkinMesh(zone,weights[i])),...createLockMeshes()];
  const skinFace=bindMaterial({image:face},meshes,['left','right']);
  const skinHair=bindMaterial({image:front},meshes,['head','lockLeft','lockRight']);
  const skinShadow=bindMaterial({image:shadow},meshes,['head','lockLeft','lockRight']);
  const facialCanvas=makeCanvas(),facialCtx=readContext(facialCanvas);
  const deform=pose=>meshes.map(mesh=>skinVertices(mesh,pose));
  // The renderer uses the supplied rest image as the colour reference. Store
  // only compositing-roundoff differences and reapply them after a pose change.
  function assemble(view,faceMaterial,frontMaterial,shadowMaterial,pressure) {
    ctx.clearRect(0,0,WIDTH,HEIGHT);
    if(view==='composite') ctx.drawImage(stage,0,0);
    if(view!=='face') ctx.drawImage(rear,0,0);
    if(view==='hair') {
      // Keep the rear cutout on the shape of the resting face. The front locks
      // can still cross the transparent opening as their bones turn.
      ctx.globalCompositeOperation='destination-out';
      ctx.drawImage(face,0,0);
      ctx.globalCompositeOperation='source-over';
    } else {
      facialCtx.clearRect(0,0,WIDTH,HEIGHT);
      facialCtx.drawImage(faceMaterial,0,0);
      drawFace(facialCtx,pressure);
      if(view==='composite') {
        facialCtx.globalCompositeOperation='source-atop';
        facialCtx.drawImage(shadowMaterial,0,0);
        facialCtx.globalCompositeOperation='source-over';
      }
      ctx.drawImage(facialCanvas,0,0);
    }
    if(view!=='face') ctx.drawImage(frontMaterial,0,0);
    if(view==='composite') ctx.drawImage(lashes,0,0);
  }
  assemble('composite',face,front,shadow,{});
  const rest=ctx.getImageData(0,0,WIDTH,HEIGHT);
  ctx.drawImage(neutral,0,0);
  const reference=ctx.getImageData(0,0,WIDTH,HEIGHT).data, correction=[];
  for(let i=0;i<reference.length;i++) if(reference[i]!==rest.data[i]) correction.push([i,reference[i]-rest.data[i]]);
  let gpu, fallbackReason;
  if(backend!=='cpu') {
    try {
      gpu=createGpuPainter({width:WIDTH,height:HEIGHT,meshes,bodyMesh,drawFace,background,coverage,
        reference,plates:{stage,rear,face,front,shadow,lashes}});
    } catch(error) {
      if(backend==='gpu') throw error;
      fallbackReason=String(error.message||error);
    }
  }
  canvas.dataset.renderer=gpu?'webgl2':'canvas2d';
  let previous, lastInputs;
  function draw(offsets={}, dynamics={}, view='composite') {
    const pose=solvePose(offsets,dynamics);
    const pressure=Object.fromEntries(zones.map(zone=>[zone,dynamics.pressure?.[zone] ??
      Math.min(1, Math.max(0, zone==='head' ? pose.commands.head[1]/9 :
        pose.commands[zone][0]*(zone==='left'?1:-1)/10))]));
    const performance=dynamics.performance;
    const expression=performance ? {...pressure,performance} : pressure;
    const inputs=[view,...zones.flatMap(z=>pose.commands[z]),...pose.fringe,...zones.flatMap(z=>pose.body[z]),
      ...pose.hairLocks.left,...pose.hairLocks.right,...Object.values(pressure),
      performance?.breath??0,performance?.blink??0,performance?.gazeX??0,performance?.gazeY??0];
    if(previous && inputs.every((v,i)=>v===lastInputs[i])) return previous;
    previous=pose; lastInputs=inputs;
    if(view==='composite' && inputs.slice(1).every(v=>v===0)) {display.drawImage(neutral,0,0);return pose;}
    const vertices=meshes.map(mesh=>{
      const drive=mesh.zone==='lockLeft' ? pose.hairLocks.left : mesh.zone==='lockRight' ? pose.hairLocks.right : pose.commands[mesh.zone];
      return drive.some(v=>v!==0) || mesh.zone==='head' && pose.fringe.some(v=>v!==0) ? skinVertices(mesh,pose) : null;
    });
    if(gpu && gpu.lost()) {
      gpu=null; fallbackReason='WebGL context lost'; canvas.dataset.renderer='canvas2d';
    }
    if(gpu){
      gpu.draw(vertices,deformBody(pose),expression,view);
      display.globalCompositeOperation='copy';
      display.drawImage(gpu.canvas,0,0);
      display.globalCompositeOperation='source-over';
      return pose;
    }
    const maps=new Map();
    meshes.forEach((mesh,i)=>{if(vertices[i]) maps.set(mesh.zone,remap(mesh,vertices[i]));});
    assemble(view,view==='hair'?null:skinFace.skin(maps),view==='face'?null:skinHair.skin(maps),
      view==='composite'?skinShadow.skin(maps):null,expression);
    const rgba=ctx.getImageData(0,0,WIDTH,HEIGHT);
    if(view==='composite') for(const [i,difference] of correction) rgba.data[i]+=difference;
    if (performance?.breath || zones.some(z=>pose.body[z].some(v=>v!==0))) paintBody(rgba,deformBody(pose),view!=='composite');
    else display.putImageData(rgba,0,0);
    return pose;
  }
  let warmupMs=0;
  if(gpu && prewarm){
    // WebKit can defer a pipeline's first real execution until a textured
    // draw. Exercise the same five local meshes, expression upload, whole
    // body pass and 2D handoff on the launch task, before input is enabled.
    // The following neutral draw occurs before the browser can present.
    const started=performance.now();
    draw({head:{x:.008,y:.004},left:{x:.008,y:.004},right:{x:-.008,y:.004}});
    // Read one rendered texel through the *final* 2D canvas. A GL-only flush
    // would not wait for the cross-context copy consumed by the real view.
    display.getImageData(285,300,1,1);
    warmupMs=performance.now()-started;
  }
  draw();
  return {draw,deform,meshes,bodyMesh,deformBody,warmupMs,get backend(){return gpu?'webgl2':'canvas2d';},
    get fallbackReason(){return fallbackReason;}};
}
