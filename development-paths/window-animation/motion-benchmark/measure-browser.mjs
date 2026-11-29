import {loadLayerRig, createLayerRenderer} from '../layering/layer-renderer.mjs';

const zones=['head','left','right'];
const fixed=['eyeLeft','eyeRight','starInterior','fingersLeft','fingersRight','sill','background'];

function roiIndices(shapes,width,height) {
  function contains([kind,...v],x,y) {
    if (kind==='rect') return x>=v[0] && x<v[2] && y>=v[1] && y<v[3];
    if (kind==='ellipse') return ((x-v[0])/v[2])**2 + ((y-v[1])/v[3])**2 <= 1;
    if (kind!=='poly') throw Error('Unknown ROI: '+kind);
    let inside=false;
    for (let i=0,j=v.length-2; i<v.length; j=i,i+=2) {
      if ((v[i+1]>y)!==(v[j+1]>y) && x<(v[j]-v[i])*(y-v[i+1])/(v[j+1]-v[i+1])+v[i]) inside=!inside;
    }
    return inside;
  }
  const indices=[];
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    if (shapes.some(shape=>contains(shape,x+.5,y+.5))) indices.push(y*width+x);
  }
  if (!indices.length) throw Error('Empty marked region');
  return Uint32Array.from(indices);
}

function compare(a,b,indices,threshold=0) {
  let changed=0;
  if (!indices) {
    const aa=new Uint32Array(a.buffer), bb=new Uint32Array(b.buffer);
    for (let i=0;i<aa.length;i++) if (aa[i]!==bb[i]) changed++;
  } else {
    for (const i of indices) for (let c=i*4; c<i*4+4; c++) {
      if (Math.abs(a[c]-b[c])>threshold) {changed++;break;}
    }
  }
  return changed;
}

// Inspect exactly the visible gradient triangles, using posed layer alpha even
// when the old and new owners overlap. Constant-weight triangles have J=I.
function buildGeometry(rig, render, pixels) {
  const {width,height,layers,weights}=rig;
  const readAlpha=(layer,offsets={})=>{
    render({view:'layer',selected:layer.id,offsets});
    const rgba=pixels(), out=new Uint8Array(width*height);
    for (let p=0;p<out.length;p++) out[p]=rgba[4*p+3];
    return out;
  };
  const rest=layers.map(layer=>readAlpha(layer));
  const fields=new Map();
  for (const zone of zones) {
    const {values:w,left,right,top,bottom}=weights.get(zone), vertices=new Set(), triangles=[];
    function add(a,b,c,gx,gy) {
      if (gx===0 && gy===0) return;
      vertices.add(a); vertices.add(b); vertices.add(c);
      triangles.push([a,b,c,gx/255,gy/255]);
    }
    for (let y=Math.max(0,top-1);y<=Math.min(height-2,bottom);y++) {
      for (let x=Math.max(0,left-1);x<=Math.min(width-2,right);x++) {
        const a=y*width+x, b=a+1, c=a+width, d=c+1;
        add(a,b,c,w[b]-w[a],w[c]-w[a]);
        add(d,c,b,w[d]-w[c],w[d]-w[b]);
      }
    }
    fields.set(zone,{vertices:[...vertices],triangles});
  }
  return offsets=>{
    const moving=new Set(zones.filter(zone=>offsets[zone].some(v=>v!==0)));
    const alpha=layers.map((layer,i)=>moving.has(layer.driver)?readAlpha(layer,offsets):rest[i]);
    const mass=new Float32Array(width*height);
    let evaluated=0, folded=0, stretched=0, minDet=1, maxRatio=1;
    for (const zone of moving) {
      const {vertices,triangles}=fields.get(zone), [dx,dy]=offsets[zone];
      for (const p of vertices) {
        let transmittance=1, visible=0;
        for (let i=layers.length-1;i>=0 && transmittance>0;i--) {
          const a=alpha[i][p]/255;
          if (layers[i].driver===zone) visible+=transmittance*a;
          transmittance*=1-a;
        }
        mass[p]=visible;
      }
      for (const [a,b,c,gx,gy] of triangles) {
        if (Math.min(mass[a],mass[b],mass[c])<.10) continue;
        evaluated++;
        const determinant=1-dx*gx-dy*gy;
        minDet=Math.min(minDet,determinant);
        if (determinant<=0) {folded++;continue;}
        const sum=(1-dx*gx)**2+(dx*gy)**2+(dy*gx)**2+(1-dy*gy)**2;
        const ratio=(sum+Math.sqrt(Math.max(0,sum*sum-4*determinant**2)))/(2*determinant);
        maxRatio=Math.max(maxRatio,ratio);
        if (ratio>=3) stretched++;
      }
    }
    if (moving.size && !evaluated) throw Error('No visible weighted gradients');
    return {folded,stretched,minDet,maxRatio};
  };
}

// Called in the actual demo.html tab. The driver sets a virtual monotonic clock
// and runs only the rAF callbacks due at each sample. No wall-clock FPS inferred.
export async function measure(trace,marks) {
  const surface=document.querySelector('#surface'), actor=document.querySelector('#actor');
  const rect=surface.getBoundingClientRect(), {width,height}=actor;
  if (rect.width!==trace.width || rect.height!==trace.height || width!==570 || height!==475) throw Error('Fixture size mismatch');
  const actorCtx=actor.getContext('2d',{willReadFrequently:true});
  const pixels=ctx=>ctx.getImageData(0,0,width,height).data;
  const idleImage=new Image(); idleImage.src='./examples/apricot/idle.png'; await idleImage.decode();
  const probe=document.createElement('canvas');
  const rig=await loadLayerRig(new URL('./examples/apricot/layers/manifest.json',location.href));
  const render=createLayerRenderer(probe,rig), ctx=probe.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(idleImage,0,0);
  const neutral=pixels(ctx);
  render({hiddenLayers:['background']}); const neutralFG=pixels(ctx);
  const rois=Object.fromEntries([...fixed,...zones,'internal'].map(id=>[id,roiIndices(marks[id],width,height)]));
  const geometry=buildGeometry(rig,render,()=>pixels(ctx));
  const cached=new Map();
  let previous=neutral;
  const rows=[];
  for (const frame of trace.frames) {
    const {offsets,tMs,events}=frame;
    window.fixtureClock.now=tMs;
    for (const {type,id,x,y} of events) {
      surface.dispatchEvent(new PointerEvent('pointer'+type,{
        pointerId:id,pointerType:'touch',isPrimary:true,button:0,buttons:type==='up'||type==='cancel'?0:1,
        clientX:rect.left+x,clientY:rect.top+y,bubbles:true,cancelable:true,
      }));
    }
    window.fixtureClock.flush();
    if (surface.dataset.phase!==frame.phase || surface.dataset.zone!==(frame.zone??'')) throw Error('DOM gesture mismatch at frame '+frame.index);
    const actual=pixels(actorCtx);
    const cacheKey=JSON.stringify(offsets);
    let row=cached.get(cacheKey);
    if (!row) {
      render({offsets});
      if (compare(pixels(ctx),actual)!==0) throw Error('Demo and trace renderer differ at frame '+frame.index);
      render({offsets,hiddenLayers:['background']});
      const fg=pixels(ctx);
      let holes=0;
      for (const p of rois.internal) if (neutralFG[4*p+3]>=250 && fg[4*p+3]<250) holes++;
      row={
        fixed:Object.fromEntries(fixed.map(id=>[id,compare(actual,neutral,rois[id])])),
        localExact:Object.fromEntries(zones.map(id=>[id,compare(actual,neutral,rois[id])])),
        local:Object.fromEntries(zones.map(id=>[id,compare(actual,neutral,rois[id],2)])),
        neutralChanged:compare(actual,neutral),holes,...geometry(offsets),
      };
      cached.set(cacheKey,row);
    } else {
      // Repeated poses still exercise the real demo canvas. A stalled/jittering
      // renderer must not accidentally pass because the geometry reused a pose.
      render({offsets});
      if (compare(pixels(ctx),actual)!==0) throw Error('Repeated pose differs at frame '+frame.index);
    }
    const stepLocal=Object.fromEntries(zones.map(id=>[id,compare(actual,previous,rois[id],2)]));
    rows.push({...row,changedSincePrevious:compare(actual,previous),stepLocal});
    previous=actual;
  }
  return {rows,roiSizes:Object.fromEntries(Object.entries(rois).map(([k,v])=>[k,v.length]))};
}
