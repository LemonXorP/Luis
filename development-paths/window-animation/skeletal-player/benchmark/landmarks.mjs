// Independent texture landmarks. Coordinates address the neutral 570 × 475 asset.
const identity = {
  leftIris:{box:[211,276,242,296],center:[227,284]},
  rightIris:{box:[333,276,368,296],center:[351,284]},
  star:{box:[400,165,429,193],center:[414,179]},
};
export const support = {
  leftShoulder:{box:[233,394,249,407],center:[241,401]},
  rightShoulder:{box:[319,394,335,407],center:[328,401]},
  leftWrist:{box:[184,397,204,412],center:[195,405]},
  rightWrist:{box:[360,397,381,412],center:[371,405]},
};
const rounded=v=>Number(v.toFixed(4));
const width=570;
export function transformPoint(m,x,y) {
  return [m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];
}
// At a destination texel centre, compare actual RGB to the rest image sampled
// using the predicted rigid transform. The eyelid and mouth are outside these boxes.
function fit(ref, rendered, box, transform, correctionX=0,correctionY=0,step=2) {
  const [a,b,c,d,ex,ey]=transform, e=ex+correctionX,f=ey+correctionY,det=a*d-b*c;
  const centre=transformPoint([a,b,c,d,e,f],(box[0]+box[2])/2,(box[1]+box[3])/2);
  let errors=0,count=0;
  const radiusX=Math.ceil((box[2]-box[0])/2)+2,radiusY=Math.ceil((box[3]-box[1])/2)+2;
  for(let y=Math.floor(centre[1])-radiusY;y<=centre[1]+radiusY;y+=step) for(let x=Math.floor(centre[0])-radiusX;x<=centre[0]+radiusX;x+=step) {
    const dx=x+.5-e,dy=y+.5-f,sx=(d*dx-c*dy)/det-.5,sy=(-b*dx+a*dy)/det-.5;
    if(sx<box[0]||sx>box[2]||sy<box[1]||sy>box[3]) continue;
    const x0=Math.floor(sx),y0=Math.floor(sy),tx=sx-x0,ty=sy-y0;
    const i=4*(y0*width+x0),j=4*(y*width+x);
    for(let channel=0;channel<3;channel++){
      const k=i+channel;
      const expected=(ref[k]*(1-tx)+ref[k+4]*tx)*(1-ty)+(ref[k+4*width]*(1-tx)+ref[k+4*width+4]*tx)*ty;
      errors+=Math.abs(expected-rendered[j+channel]);count++;
    }
  }
  if(!count) throw Error('Invalid projected artwork landmark');
  return errors/count;
}
export function headIdentity(ref,rendered,pose) {
  const transform=pose.byId.get('skull').skin;
  const result={};
  for(const [key,{box}] of Object.entries(identity)) result[key]=rounded(fit(ref,rendered,box,transform));
  return result;
}
function track(ref,rendered,{box,center},transform) {
  // Search the rendered pixels for a translation correction, independent of bones.
  let winner={dx:0,dy:0,mae:fit(ref,rendered,box,transform,0,0,1)};
  for(const [step,count] of [[1,3],[.25,3],[.0625,2]]){
    const origin=winner;
    for(let i=-count;i<=count;i++) for(let j=-count;j<=count;j++){
      const dx=origin.dx+i*step,dy=origin.dy+j*step;
      const mae=fit(ref,rendered,box,transform,dx,dy,1);
      if(mae<winner.mae-1e-9) winner={dx,dy,mae};
    }
  }
  const predicted=transformPoint(transform,...center);
  const x=predicted[0]-center[0]+winner.dx,y=predicted[1]-center[1]+winner.dy;
  return {x:rounded(x),y:rounded(y),travelPx:rounded(Math.hypot(x,y)),fitMeanRgbError:rounded(winner.mae),
    correctionPx:rounded(Math.hypot(winner.dx,winner.dy))};
}
export function visibleBodyMotion(ref,rendered,pose) {
  const result={};
  for(const [k,landmark] of Object.entries(identity)) result[k]=track(ref,rendered,landmark,pose.byId.get('skull').skin);
  result.crownParting=track(ref,rendered,{box:[269,28,309,49],center:[289,38]},pose.byId.get('skull').skin);
  for(const [k,landmark] of Object.entries(support)) result[k]=track(ref,rendered,landmark,[1,0,0,1,0,0]);
  const a=result.leftIris,b=result.rightIris;
  result.eyeSpacingDriftPx=rounded(Math.abs(Math.hypot(124+b.x-a.x,b.y-a.y)-124));
  return result;
}

const identityMap=[1,0,0,1,0,0];
function rgbAtHeadPixel(rgba,x,y,m) {
  const [sx,sy]=transformPoint(m,x+.5,y+.5);
  const x0=Math.floor(sx-.5),y0=Math.floor(sy-.5),tx=sx-.5-x0,ty=sy-.5-y0;
  const a=4*(y0*width+x0),b=a+4*width;
  return [0,1,2].map(c=>(1-ty)*(rgba[a+c]*(1-tx)+rgba[a+c+4]*tx)+ty*(rgba[b+c]*(1-tx)+rgba[b+c+4]*tx));
}
function lashBoundary(data,x,m,low,high) {
  const gradient=y=>{
    const above=rgbAtHeadPixel(data,x,y-1,m),below=rgbAtHeadPixel(data,x,y+1,m);
    return above[1]-below[1];
  };
  let best=low;
  for(let y=low+1;y<=high;y++) if(gradient(y)>gradient(best)) best=y;
  const l=gradient(best-1),v=gradient(best),r=gradient(best+1);
  return best + Math.max(-.5,Math.min(.5,(r-l)/(2*(2*v-l-r)||1)));
}
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
function mouthLine(data,x,m) {
  let weight=0,coordinate=0;
  for(let y=335;y<=349;y++) {
    const green=rgbAtHeadPixel(data,x,y,m)[1];
    const amount=Math.max(0,157-green);
    coordinate+=y*amount;weight+=amount;
  }
  return weight?coordinate/weight:null;
}
export function faceExpression(ref,rendered,pose){
  const m=pose.byId.get('skull').skin,out={};
  for (const [side,xs] of Object.entries({left:[209,214,219,224,229],right:[338,343,348,353,358]})) {
    const shifts=xs.map(x=>{
      const neutral=lashBoundary(ref,x,identityMap,239,256);
      return lashBoundary(rendered,x,m,Math.floor(neutral)-2,Math.ceil(neutral)+9)-neutral;
    });
    out[side+'LidDownPx']=rounded(median(shifts));
  }
  for(const [side,xs] of Object.entries({left:[277,278,279,280,281],right:[296,297,298,299,300]})){
    const shifts=xs.flatMap(x=>{
      const before=mouthLine(ref,x,identityMap),after=mouthLine(rendered,x,m);
      return before===null||after===null?[]:[before-after];
    });
    if(shifts.length<2) throw Error('Mouth corner landmarks not found: '+side);
    out[side+'MouthUpPx']=rounded(median(shifts));
  }
  return out;
}
