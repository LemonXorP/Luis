// Facial response is authored in the neutral head's coordinate system, before the head/neck pose.
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo,v));
const ease = t => { t=clamp(t,0,1); return t*t*(3-2*t); };
const limit = v => clamp(Number.isFinite(v) ? v : 0,0,1);

function panel(neutral,x,y,w,h) {
  const canvas=Object.assign(document.createElement('canvas'),{width:w,height:h});
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(neutral,x,y,w,h,0,0,w,h);
  const src=ctx.getImageData(0,0,w,h).data;
  const patch=ctx.createImageData(w,h);
  function write(i,sx,sy,alpha=255) {
    sx=clamp(sx,0,w-1); sy=clamp(sy,0,h-1);
    const x0=Math.floor(sx), y0=Math.floor(sy);
    const a=4*(y0*w+x0), b=4*(y0*w+Math.min(w-1,x0+1));
    const c=4*(Math.min(h-1,y0+1)*w+x0), d=4*(Math.min(h-1,y0+1)*w+Math.min(w-1,x0+1));
    const fx=sx-x0, fy=sy-y0;
    for(let k=0;k<3;k++) patch.data[i+k]=(1-fy)*(src[a+k]*(1-fx)+src[b+k]*fx)+fy*(src[c+k]*(1-fx)+src[d+k]*fx);
    patch.data[i+3]=alpha;
  }
  return {canvas,ctx,patch,write,x,y,w,h};
}

function eyelid(neutral,lash,left,right) {
  const plate=panel(neutral,left,231,right-left+1,44);
  const {w,h,ctx,patch,write}=plate;
  // Only the upper lash labels the changing surface. The iris below its new edge stays still.
  ctx.clearRect(0,0,w,h);
  ctx.drawImage(lash,left,plate.y,w,h,0,0,w,h);
  const mask=ctx.getImageData(0,0,w,h).data;
  const top=[], bottom=[];
  for(let x=0;x<w;x++) {
    const rows=[];
    for(let y=7;y<h;y++) if(mask[4*(y*w+x)+3]>=130) rows.push(y);
    top.push(rows.length ? rows[0] : h);
    bottom.push(rows.length ? Math.min(rows.at(-1),rows[0]+12) : h);
  }
  const median=(values,x)=>[...values.slice(Math.max(0,x-2),Math.min(w,x+3))].sort((a,b)=>a-b)[Math.floor((Math.min(w,x+3)-Math.max(0,x-2))/2)];
  const columns=top.map((_,x)=>({
    t:median(top,x),b:median(bottom,x),
    weight:Math.sin(Math.PI*x/(w-1))**1.5
  }));
  let previous;
  return (target,amount)=>{
    if(amount<=0) return;
    if (amount!==previous) {
      patch.data.fill(0);
      for(let x=0;x<w;x++){
        const {t,b,weight}=columns[x],dy=weight*amount;
        if(t===h || dy<.008) continue;
        const start=t-12, skinEnd=t-3, end=b+dy+2;
        for(let y=Math.max(0,Math.ceil(start));y<Math.min(h,Math.ceil(end));y++){
          // Stretch a narrow strip of skin above the lid; below it translate the painted lash.
          // No rigid scaling of the eye or its pupil. Feather the antialiased lower edge.
          const sy=y<skinEnd+dy ? start+(y-start)*(skinEnd-start)/(skinEnd-start+dy) : y-dy;
          write(4*(y*w+x),x,sy,255*clamp((end-y)/2,0,1));
        }
      }
      ctx.putImageData(patch,0,0);
      previous=amount;
    }
    target.drawImage(plate.canvas,left,plate.y);
  };
}

function mouth(neutral) {
  const plate=panel(neutral,265,331,51,25);
  const {w,h,ctx,patch,write}=plate;
  let lastLeft, lastRight;
  return (target,left,right)=>{
    if (!(left||right)) return;
    if (left!==lastLeft || right!==lastRight) {
      patch.data.fill(0);
      for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
        const px=x+plate.x, py=y+plate.y;
        const a=ease(1-((px-277)/12)**2-((py-342)/9)**2)*left;
        const b=ease(1-((px-302)/12)**2-((py-342)/9)**2)*right;
        if(a+b<.001) continue;
        write(4*(y*w+x),x+.42*(a-b),y+a+b);
      }
      ctx.putImageData(patch,0,0);
      lastLeft=left; lastRight=right;
    }
    target.drawImage(plate.canvas,plate.x,plate.y);
  };
}

export function createFaceResponse(neutral,layers) {
  const image=id=>layers.find(layer=>layer.id===id).image;
  const left=eyelid(neutral,image('lashLeft'),182,256);
  const right=eyelid(neutral,image('lashRight'),322,394);
  const corners=mouth(neutral);
  return (ctx,pressure={})=>{
    const h=limit(pressure.head), l=limit(pressure.left), r=limit(pressure.right);
    left(ctx,Math.min(7,4.6*h+6.4*l+1.35*r));
    right(ctx,Math.min(7,4.6*h+6.4*r+1.35*l));
    corners(ctx,Math.min(2.2,1.45*h+1.95*l+.35*r),Math.min(2.2,1.45*h+1.95*r+.35*l));
  };
}
