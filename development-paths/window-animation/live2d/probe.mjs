import {bindCubismTouch} from './touch-adapter.mjs';

const limits = {head:[-23,23,-6,24],left:[-6,26,-8.2,11.8],right:[-26,6,-8.2,11.8]};
const neutral = () => ({head:{x:0,y:0},left:{x:0,y:0},right:{x:0,y:0}});
const cross = (v, i, j, k) => (v[j]-v[i])*(v[k+1]-v[i+1]) - (v[j+1]-v[i+1])*(v[k]-v[i]);

// J = [deformed triangle edges] * inverse([rest triangle edges]).
// The ratio of singular values catches shear even when det(J) is exactly one.
function anisotropy(from, to, a, b, c, detFrom, areaRatio) {
  const ux=from[b]-from[a], uy=from[b+1]-from[a+1];
  const vx=from[c]-from[a], vy=from[c+1]-from[a+1];
  const px=to[b]-to[a], py=to[b+1]-to[a+1];
  const qx=to[c]-to[a], qy=to[c+1]-to[a+1];
  const j00=(px*vy-qx*uy)/detFrom, j01=(qx*ux-px*vx)/detFrom;
  const j10=(py*vy-qy*uy)/detFrom, j11=(qy*ux-py*vx)/detFrom;
  const trace=j00*j00+j01*j01+j10*j10+j11*j11, det=Math.abs(areaRatio);
  return det ? (trace + Math.sqrt(Math.max(0,trace*trace-4*det*det)))/(2*det) : Infinity;
}

// Run on a separate fresh CubismModel, with animation, physics and pose writers stopped.
// Reports model geometry in reference-canvas pixels, independent of display scaling.
export function probeCubismRig(model, binding, referenceWidth = 570) {
  const drive = bindCubismTouch(model,binding.channels);
  const px = referenceWidth / model.getCanvasWidth();
  if (!Number.isFinite(px) || px <= 0) throw Error('模型画布无效');
  const capture = () => {
    model.update();
    return Array.from({length:model.getDrawableCount()}, (_,i) => Float64Array.from(model.getDrawableVertexPositions(i)));
  };
  drive(neutral());
  const rest = capture();
  const expected = new Set(Object.keys(binding.drawableOwners));
  const meshes = rest.map((v,i) => {
    const handle = model.getDrawableId(i).getString();
    const id = typeof handle === 'string' ? handle : handle.s;
    if (!expected.delete(id)) throw Error('未登记的 ArtMesh · ' + id);
    const zone = binding.drawableOwners[id];
    const triangles = model.getDrawableVertexIndices(i);
    if (!['fixed','head','left','right'].includes(zone) || !triangles?.length || triangles.length % 3 !== 0 ||
        v.length < 6 || !v.every(Number.isFinite) || !Array.from(triangles).every(k => 2*k+1 < v.length)) {
      throw Error('归属或网格数据无效 · ' + id);
    }
    return {id,zone,triangles};
  });
  if (expected.size) throw Error('缺少登记的 ArtMesh · ' + [...expected].join(', '));
  const poses = [];
  try {
    for (const [zone,[xmin,xmax,ymin,ymax]] of Object.entries(limits)) {
      for (const x of [xmin,0,xmax]) for (const y of [ymin,0,ymax]) {
        if (!x && !y) continue;
        const offsets = neutral();
        offsets[zone] = {x:x/570,y:y/475};
        drive(offsets);
        const vertices = capture();
        let lockedPx = 0, movingPx = 0, minAreaRatio = 1, maxAreaRatio = 1, maxAnisotropy = 1;
        for (const [i, {zone:owner, triangles:t}] of meshes.entries()) {
          const from = rest[i], to = vertices[i];
          if (from.length !== to.length || !to.every(Number.isFinite)) throw Error('畸形顶点 · ' + meshes[i].id);
          for (let a=0; a<from.length; a+=2) {
            const delta = Math.hypot(to[a]-from[a],to[a+1]-from[a+1])*px;
            if (owner === zone) movingPx = Math.max(movingPx,delta);
            else lockedPx = Math.max(lockedPx,delta);
          }
          for (let k=0; k<t.length; k+=3) {
            const a=t[k]*2,b=t[k+1]*2,c=t[k+2]*2;
            const oldArea = cross(from,a,b,c);
            if (Math.abs(oldArea)*px*px <= 1e-6) throw Error('静息网格存在退化三角形 · ' + meshes[i].id);
            const ratio = cross(to,a,b,c)/oldArea;
            maxAnisotropy = Math.max(maxAnisotropy,anisotropy(from,to,a,b,c,oldArea,ratio));
            minAreaRatio = Math.min(minAreaRatio,ratio); maxAreaRatio = Math.max(maxAreaRatio,ratio);
          }
        }
        poses.push({zone,x,y,lockedPx,movingPx,minAreaRatio,maxAreaRatio,maxAnisotropy,
          pass:lockedPx <= .05 && movingPx >= .1 && minAreaRatio >= .75 && maxAreaRatio <= 1.33 && maxAnisotropy < 3});
      }
    }
  } finally {
    drive(neutral());
    model.update();
  }
  return {stage:'cubism-mesh-sweep',poses,pass:poses.every(p=>p.pass)};
}
