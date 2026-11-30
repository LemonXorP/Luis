// Body skin over the registered portrait. The free head, neck, two shoulders and
// arched wrists transfer a touch to two supports; the fingertips/sill stay put.
const smooth = x => {
  const t = Math.min(1,Math.max(0,x));
  return t*t*(3-2*t);
};
const fade = (x,a,b) => smooth((x-a)/(b-a));

export const bodyBones = [
  {id:'chest', parent:'root', rest:[286,401], driver:'chest'},
  {id:'neck', parent:'chest', rest:[286,383], driver:'neck'},
  {id:'skull', parent:'neck', rest:[285,220], driver:'skull'},
  {id:'shoulderLeft', parent:'chest', rest:[239,399], driver:'shoulderLeft'},
  {id:'shoulderRight', parent:'chest', rest:[334,399], driver:'shoulderRight'},
  {id:'wristLeft', parent:'root', rest:[195,403], driver:'wristLeft'},
  {id:'wristRight', parent:'root', rest:[370,403], driver:'wristRight'},
];

export function trunkLoad(commands) {
  const [hx,hy]=commands.head, [lx,ly]=commands.left, [rx,ry]=commands.right;
  return {side:.78*hx+lx+rx, down:hy+.23*(lx-rx)+.40*(ly+ry),
    left:Math.max(0,lx), right:Math.max(0,-rx)};
}

export function bodyJoint(driver, load) {
  const {side,down,left,right,breath=0}=load;
  switch (driver) {
    case 'chest': return [.043*side,.060*down-.9*breath,.00043*side];
    case 'neck': return [.06*side,.087*down,.00115*side];
    case 'skull': return [.05*side,.100*down-.25*breath,.00037*side];
    case 'shoulderLeft': return [.060*side,-.065*down-.10*left+.028*right-.4*breath,-.00063*left];
    case 'shoulderRight': return [.060*side,-.065*down-.10*right+.028*left-.4*breath,.00063*right];
    case 'wristLeft': return [.062*side,.087*down+.070*left,.0014*left];
    case 'wristRight': return [.062*side,.087*down+.070*right,-.0014*right];
  }
  return [0,0,0];
}

const ids=bodyBones.map(b=>b.id);
function influences(x,y) {
  // Outside the drawing and below the knuckles the source is immobile. Pin y=416
  // before the sill at 420. The exact pin rows are included in the triangle grid.
  const live=fade(x,42,128)*(1-fade(x,444,531))*(1-fade(y,400,416));
  if (!live) return ids.map(()=>0);
  const head=1-fade(y,350,401);
  const neck=(1-head)*(1-fade(y,377,406));
  const lower=1-head-neck;
  const leftWrist=(1-fade(Math.abs(x-195),15,41))*fade(y,383,399);
  const rightWrist=(1-fade(Math.abs(x-370),15,41))*fade(y,383,399);
  const sleeve=lower*(1-leftWrist-rightWrist);
  const sL=1-fade(Math.abs(x-239),8,45),sR=1-fade(Math.abs(x-334),8,45);
  return [sleeve*(1-sL-sR),neck,head,sleeve*sL,sleeve*sR,
    lower*leftWrist,lower*rightWrist].map(value=>value*live);
}

export function projectBodyPoint(pose,x,y) {
  return transform(x,y,influences(x,y),0,pose.bodyPalette);
}

function transform(x,y,w,offset,palette) {
  let px=x,py=y;
  for(let i=0;i<ids.length;i++) {
    const k=w[offset+i];
    if (!k) continue;
    const m=palette[i];
    px+=k*((m[0]-1)*x+m[2]*y+m[4]);
    py+=k*(m[1]*x+(m[3]-1)*y+m[5]);
  }
  // On the top edge tangential motion is free; only the normal coordinate must
  // stay on the canvas. This lets the visible crown rotate with the skull while
  // the independent background plate remains unmoved.
  return [px,y+(py-y)*fade(y,0,40)];
}

export const bodyPalette = byId => ids.map(id=>byId.get(id).skin);

export function createBodyMesh(width,height) {
  const grid=(size,extra)=>[...new Set([0,size,...Array.from({length:Math.floor(size/12)},(_,i)=>12*(i+1)),...extra])].sort((a,b)=>a-b);
  const xs=grid(width,[42,128,444,531]), ys=grid(height,[16,82,350,377,400,406,416,420]);
  const rest=new Float32Array(xs.length*ys.length*2);
  const weights=new Float32Array(xs.length*ys.length*ids.length);
  const indices=[];
  for(let j=0;j<ys.length;j++) for(let i=0;i<xs.length;i++){
    const v=j*xs.length+i,x=xs[i],y=ys[j];
    rest.set([x,y],2*v);weights.set(influences(x,y),v*ids.length);
    if (i+1<xs.length && j+1<ys.length)
      indices.push(v,v+1,v+xs.length,v+1,v+1+xs.length,v+xs.length);
  }
  return {zone:'body',rest,weights,indices:new Uint16Array(indices),bounds:[0,0,width,height]};
}

export function skinBodyVertices(mesh,pose) {
  const out=new Float32Array(mesh.rest.length);
  for(let p=0;p<out.length;p+=2) {
    const [x,y]=transform(mesh.rest[p],mesh.rest[p+1],mesh.weights,p/2*ids.length,pose.bodyPalette);
    out[p]=x;out[p+1]=y;
  }
  return out;
}
