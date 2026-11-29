// Screen-left and screen-right locks of the registered front-hair plate.
// All points and displacements are in the skull's 570 × 475 design coordinates.
const locks = [
  {side:'left', name:'Left', bounds:[96,176,248,360], root:[157,214], tip:[193,321]},
  {side:'right', name:'Right', bounds:[328,176,480,360], root:[420,221], tip:[382,321]},
];

export const lockBones = locks.flatMap(({side,name,root,tip}) => [
  {id:'lock'+name+'Root', parent:'skull', rest:root, lockSide:side, driver:'lockRoot'},
  {id:'lock'+name+'Tip', parent:'lock'+name+'Root', rest:tip, lockSide:side, driver:'lockTip'},
]);

function limited(x,y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('鬓发输入需要有限坐标');
  return [Math.max(-6,Math.min(6,x)), Math.max(-4,Math.min(4,y))];
}

export function lockCommands(cheeks,body,fringe,override) {
  const result={};
  for (const {side} of locks) {
    if (override?.[side]) {
      result[side]=limited(...override[side]);
      continue;
    }
    const inward=side==='left'?1:-1;
    const [localX,localY]=cheeks[side], [loadX,loadY]=body[side];
    const both=body.left[0]+body.right[0];
    // The forelock's delayed driver reaches the hanging ends after the root.
    // A vertical brush splays the two ends in opposite directions. Rubbing a
    // cheek brushes its own lock while the far lock trails the skull's tilt.
    result[side]=limited(
      .15*fringe[0] + .035*body.head[0] - inward*.037*fringe[1]
        + .24*loadX -.045*both + .065*(loadX-localX),
      .15*fringe[1] - inward*.060*loadX + .19*loadY + .04*(loadY-localY),
    );
  }
  return result;
}

const ramp = (value, start, end) => {
  const t=Math.max(0,Math.min(1,(value-start)/(end-start)));
  return t*t*(3-2*t);
};

// Weight the cheek-length tapered curl. Its edge is painted on the hair plate;
// sampling the same vertices must never move an underlying eyelid or cheek.
export function createLockMeshes() {
  return locks.map(({side,name,bounds,root,tip})=>{
    const step=8,[left,top,right,bottom]=bounds;
    const cols=(right-left)/step+1, rows=(bottom-top)/step+1;
    const rest=new Float32Array(cols*rows*2), weights=new Float32Array(rest.length);
    const indices=new Uint16Array((cols-1)*(rows-1)*6);
    let tri=0;
    for(let j=0;j<rows;j++) for(let i=0;i<cols;i++) {
      const k=cols*j+i, x=left+step*i, y=top+step*j;
      rest.set([x,y],2*k);
      const shaft=ramp(y,238,326);
      const center=root[0]+(tip[0]-root[0])*shaft;
      const width=1-ramp(Math.abs(x-center),22,50);
      // The right lock starts below the fixed golden clasp. At the bottom
      // the front lock ends above the bob and the hands on the sill.
      const length=ramp(y,side==='right'?224:188,281)*(1-ramp(y,328,353));
      const tipBlend=ramp(y,238,315);
      if (i>0 && i<cols-1 && j>0 && j<rows-1) {
        weights[2*k]=width*length*(1-tipBlend);
        weights[2*k+1]=width*length*tipBlend;
      }
      if (i+1<cols && j+1<rows) {
        indices.set([k,k+1,k+cols,k+1,k+cols+1,k+cols],tri);
        tri+=6;
      }
    }
    return {zone:'lock'+name,rest,weights,indices,bounds,joints:['lock'+name+'Root','lock'+name+'Tip']};
  });
}
