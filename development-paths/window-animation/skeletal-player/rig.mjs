import {bodyBones,bodyJoint,bodyPalette,trunkLoad} from './body-rig.mjs';
import {lockBones,lockCommands} from './hair-motion.mjs';
export {projectBodyPoint} from './body-rig.mjs';

// Positions and translations use the 570 × 475 master canvas, y down.
export const WIDTH = 570;
export const HEIGHT = 475;
// A fixed eye-line separates the head and cheek meshes even when both are returning.
export const CHEEK_TOP = 304;
export const zones = ['head', 'left', 'right'];

const skeleton = [
  {id:'root', parent:null, rest:[285,405]},
  ...bodyBones,
  {id:'crownBase', parent:'skull', rest:[287,62], zone:'head'},
  {id:'crown', parent:'crownBase', rest:[274,135], zone:'head', driver:'crown'},
  {id:'fringeTip', parent:'crown', rest:[290,205], zone:'head', driver:'fringe'},
  ...lockBones,
  {id:'leftBase', parent:'skull', rest:[182,348], zone:'left'},
  {id:'leftPad', parent:'leftBase', rest:[220,329], zone:'left', driver:'pad'},
  {id:'leftInner', parent:'leftPad', rest:[245,331], zone:'left', driver:'inner'},
  {id:'rightBase', parent:'skull', rest:[392,348], zone:'right'},
  {id:'rightPad', parent:'rightBase', rest:[356,329], zone:'right', driver:'pad'},
  {id:'rightInner', parent:'rightPad', rest:[333,331], zone:'right', driver:'inner'},
  {id:'eyeLeft', parent:'skull', rest:[227,278]},
  {id:'eyeRight', parent:'skull', rest:[351,278]},
  {id:'starClip', parent:'skull', rest:[413,177]},
  {id:'sill', parent:'root', rest:[285,420]},
  {id:'fingersLeft', parent:'sill', rest:[195,427]},
  {id:'fingersRight', parent:'sill', rest:[371,427]},
];

export const jointPairs = {
  head:['crown','fringeTip'], left:['leftPad','leftInner'], right:['rightPad','rightInner']
};
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// Affines use Canvas order [a,b,c,d,e,f]. compose(parent, local) evaluates local first.
function compose(m, n) {
  return [
    m[0]*n[0] + m[2]*n[1], m[1]*n[0] + m[3]*n[1],
    m[0]*n[2] + m[2]*n[3], m[1]*n[2] + m[3]*n[3],
    m[0]*n[4] + m[2]*n[5] + m[4], m[1]*n[4] + m[3]*n[5] + m[5]
  ];
}
const translate = (x,y) => [1,0,0,1,x,y];
const identity = translate(0,0);
const prepared = new Map();
for (const bone of skeleton) {
  const [x,y] = bone.rest;
  const [px,py] = prepared.get(bone.parent)?.rest ?? [0,0];
  prepared.set(bone.id,{...bone, local:[x-px,y-py], inverseBind:translate(-x,-y)});
}

function jointLocal(bone, dx, dy, leadX, leadY) {
  const [x,y] = bone.local;
  if (!bone.driver || (!dx && !dy)) return translate(x,y);
  const inward = bone.zone === 'left' ? 1 : -1;
  let tx, ty, angle, sx=1, sy=1;
  switch (bone.driver) {
    case 'crown':
      tx=.46*dx; ty=.63*dy; angle=-.0026*dx;
      sy=1-.0028*dy;
      break;
    case 'fringe':
      tx=.26*dx+.42*(dx-leadX); ty=.36*dy+.28*(dy-leadY); angle=-.0017*dx;
      break;
    case 'lockRoot':
      tx=.07*dx; ty=.14*dy; angle=-.0029*dx;
      break;
    case 'lockTip':
      tx=.62*dx; ty=.83*dy; angle=-.0020*dx;
      break;
    case 'pad':
      tx=.74*dx; ty=.74*dy; angle=.0018*inward*dy;
      // Transfer some inward compression into vertical fullness around the pad.
      sx=1-.0065*inward*dx; sy=1+.009*inward*dx;
      break;
    case 'inner':
      tx=.095*dx; ty=.13*dy; angle=.0010*inward*dy;
      break;
  }
  const cos=Math.cos(angle), sin=Math.sin(angle);
  return [cos*sx,sin*sx,-sin*sy,cos*sy,x+tx,y+ty];
}

// Public input matches WindowTouchModel.sample().offsets. These limits are the
// package's authored angular/translation envelope, including diagonal drags.
function limit(zone, input={}) {
  const {x=0,y=0} = input;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('骨骼输入需要有限坐标');
  const head = zone==='head';
  return [clamp(x*WIDTH,head?-23:zone==='left'?-6:-26,head?23:zone==='left'?26:6),
    clamp(y*HEIGHT,head?-6:-8.2,head?24:11.8)];
}

const trunkDrivers = new Set(bodyBones.map(b=>b.driver));
export function solvePose(offsets={}, dynamics={}) {
  const commands=Object.fromEntries(zones.map(zone=>[zone,limit(zone,offsets[zone])]));
  const fringe=offsets.fringe ? limit('head',offsets.fringe) : [...commands.head];
  const performance=dynamics.performance;
  if (performance?.hair) fringe[1]=clamp(fringe[1]+.85*performance.hair,-6,24);
  const body=Object.fromEntries(zones.map(zone=>[zone,dynamics.body ? limit(zone,dynamics.body[zone]) : commands[zone]]));
  const hairLocks=lockCommands(commands,body,fringe,dynamics.hairLocks);
  const load=trunkLoad(body);
  load.breath=performance?.breath??0;
  const byId=new Map();
  for (const bone of prepared.values()) {
    const parent=byId.get(bone.parent);
    const trunk=trunkDrivers.has(bone.driver);
    let local;
    if (trunk) {
      const [tx,ty,r]=bodyJoint(bone.driver,load), c=Math.cos(r),s=Math.sin(r);
      local=[c,r?s:0,r?-s:0,c,bone.local[0]+tx,bone.local[1]+ty];
    } else {
      const [dx,dy]=bone.lockSide ? hairLocks[bone.lockSide] :
        bone.driver==='fringe' ? fringe : commands[bone.zone] ?? [0,0];
      local=jointLocal(bone,dx,dy,...commands.head);
    }
    const world=compose(parent?.world ?? identity,local);
    const skin=compose(world,bone.inverseBind);
    // Local material deformation is evaluated before the whole-body skin; this
    // second hierarchy deliberately omits trunk motion to avoid moving the face twice.
    const localWorld=compose(parent?.localWorld ?? identity,trunk?translate(...bone.local):local);
    const localSkin=compose(localWorld,bone.inverseBind);
    const locked=['root','sill','fingersLeft','fingersRight'].includes(bone.id);
    byId.set(bone.id,{id:bone.id,parent:bone.parent,zone:bone.zone??null,locked,rest:bone.rest,
      point:[world[4],world[5]],world,skin,localWorld,localSkin});
  }
  return {commands,fringe,body,hairLocks,load,bones:[...byId.values()],byId,bodyPalette:bodyPalette(byId)};
}

function ease(value) {
  const t=clamp(value,0,1);
  return t*t*(3-2*t);
}
const STEP = 8;

// Build a forward mesh with a fixed border, a rigid residual influence,
// and two smoothly blended joints per zone. All rest vertices lie on texel edges.
export function createSkinMesh(zone, field) {
  const x0=Math.floor(field.left/STEP)*STEP-STEP, y0=Math.floor(field.top/STEP)*STEP-STEP;
  const tipLimit=zone==='head' ? Math.max(field.bottom,291) : field.bottom;
  const x1=Math.ceil(field.right/STEP)*STEP+STEP, y1=Math.ceil(tipLimit/STEP)*STEP+STEP;
  const cols=(x1-x0)/STEP+1, rows=(y1-y0)/STEP+1;
  const rest=new Float32Array(2*cols*rows), weights=new Float32Array(rest.length);
  const indices=new Uint16Array((cols-1)*(rows-1)*6);
  let triangle=0;
  for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
    const v=j*cols+i, x=x0+i*STEP, y=y0+j*STEP;
    rest[2*v]=x; rest[2*v+1]=y;
    // Keep the eye line and the central nose seam still when the cheeks overlap during handoff.
    const cheekEnvelope=zone==='head' ? 1 : ease((y-CHEEK_TOP)/24)*ease((zone==='left'?280-x:x-296)/24);
    const authored=field.values[y*WIDTH+x]/255;
    // The upper brush ends above the eyebrows. Give the lower curled forelock its own
    // gentle follow-through, down to its tip between the eyes, using the second joint.
    const tip=zone==='head' ? .35*ease(1-((x-295)/58)**2-((y-228)/63)**2) : 0;
    const strength=(authored+(1-authored)*tip)*cheekEnvelope;
    const blend=zone==='head' ? ease((y-94)/100)
      : ease((zone==='left'?x-197:378-x)/55);
    weights[2*v]=strength*(1-blend);
    weights[2*v+1]=strength*blend;
    if (i+1<cols && j+1<rows) {
      indices.set([v,v+1,v+cols,v+1,v+cols+1,v+cols],triangle);
      triangle+=6;
    }
  }
  return {zone,rest,weights,indices,joints:jointPairs[zone],bounds:[x0,y0,x1,y1]};
}

export function skinVertices(mesh, pose) {
  const [first,second]=mesh.joints.map(id=>pose.byId.get(id).localSkin);
  const {weights,rest}=mesh, out=new Float32Array(rest.length);
  for (let i=0;i<rest.length;i+=2) {
    const x=rest[i], y=rest[i+1], a=weights[i], b=weights[i+1];
    // p' = (1-a-b)p + a*(W0*B0^-1)p + b*(W1*B1^-1)p
    out[i]=x+a*((first[0]-1)*x+first[2]*y+first[4])+b*((second[0]-1)*x+second[2]*y+second[4]);
    out[i+1]=y+a*(first[1]*x+(first[3]-1)*y+first[5])+b*(second[1]*x+(second[3]-1)*y+second[5]);
  }
  return out;
}
