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

function pupilGaze(neutral,white,left) {
  const plate=panel(neutral,left,242,82,66);
  const {ctx,patch,w,h,write}=plate;
  ctx.clearRect(0,0,w,h);
  ctx.drawImage(white,left,plate.y,w,h,0,0,w,h);
  const mask=ctx.getImageData(0,0,w,h).data;
  const rows=[];
  for (let x=0;x<w;x++) {
    let top=h,bottom=-1;
    for(let y=0;y<h;y++) if(mask[4*(y*w+x)+3]>80) {
      top=Math.min(top,y);bottom=y;
    }
    rows.push([top,bottom]);
  }
  let lastX,lastY;
  return (target,xTravel,yTravel)=>{
    if (!(xTravel || yTravel)) return;
    if (xTravel!==lastX || yTravel!==lastY) {
      patch.data.fill(0);
      for(let x=0;x<w;x++) {
        const [top,bottom]=rows[x];
        for(let y=top+1;y<bottom;y++) {
          const edge=ease((y-top)/7)*ease((bottom-y)/6)*ease(Math.min(x,w-1-x)/11);
          if(edge) write(4*(y*w+x),x-xTravel*edge,y-yTravel*edge);
        }
      }
      ctx.putImageData(patch,0,0);
      lastX=xTravel;lastY=yTravel;
    }
    target.drawImage(plate.canvas,left,plate.y);
  };
}

// Upper and lower contours share the closed cubic exactly. The rest skin under
// the original eye was reconstructed using a harmonic fill constrained to the
// annotated eye/eyelash masks; forehead ink and the brow stay on their own plate.
function blinkEye(ctx,skin,closed,press,right) {
  if (!closed) return;
  const mix=(a,b)=>a+(b-a)*closed;
  const x=v=>right ? 576-v : v;
  const upper=[mix(191,195),mix(240+press,280),mix(232,231),mix(228+press,283)];
  const lower=[mix(190,195),mix(307,280),mix(242,231),mix(323,283)];
  const upperPath=(offset=0)=>ctx.bezierCurveTo(x(upper[0]),upper[1]+offset,x(upper[2]),upper[3]+offset,x(256),264);
  ctx.save();
  ctx.globalAlpha=ease(closed/.25);
  ctx.beginPath();
  ctx.rect(right ? 316 : 164,233,98,79);
  ctx.moveTo(x(177),267);
  upperPath();
  ctx.bezierCurveTo(x(lower[2]),lower[3],x(lower[0]),lower[1],x(177),267);
  ctx.closePath();
  ctx.save();
  ctx.clip('evenodd');
  ctx.drawImage(skin,0,0);
  ctx.restore();

  const thickness=mix(10.5,3.7);
  ctx.fillStyle='#412118';
  ctx.beginPath();
  ctx.moveTo(x(171),265);
  ctx.quadraticCurveTo(x(176),269,x(177),267);
  upperPath();
  ctx.bezierCurveTo(x(upper[2]),upper[3]+thickness,x(upper[0]),upper[1]+thickness,x(178),270);
  ctx.quadraticCurveTo(x(173),270,x(171),265);
  ctx.fill();
  ctx.restore();
}

export function createFaceResponse(neutral,layers,blinkSkin) {
  const image=id=>layers.find(layer=>layer.id===id).image;
  const left=eyelid(neutral,image('lashLeft'),182,256);
  const right=eyelid(neutral,image('lashRight'),322,394);
  const gazeLeft=pupilGaze(neutral,image('eyeWhiteLeft'),178);
  const gazeRight=pupilGaze(neutral,image('eyeWhiteRight'),317);
  const corners=mouth(neutral);
  return (ctx,pressure={})=>{
    const h=limit(pressure.head), l=limit(pressure.left), r=limit(pressure.right);
    const {gazeX=0,gazeY=0,blink=0}=pressure.performance??{};
    gazeLeft(ctx,gazeX,gazeY);
    gazeRight(ctx,gazeX,gazeY);
    left(ctx,Math.min(7,4.6*h+6.4*l+1.35*r));
    right(ctx,Math.min(7,4.6*h+6.4*r+1.35*l));
    blinkEye(ctx,blinkSkin,blink,4.6*h+6.4*l+1.35*r,false);
    blinkEye(ctx,blinkSkin,blink,4.6*h+6.4*r+1.35*l,true);
    corners(ctx,Math.min(2.2,1.45*h+1.95*l+.35*r),Math.min(2.2,1.45*h+1.95*r+.35*l));
  };
}
