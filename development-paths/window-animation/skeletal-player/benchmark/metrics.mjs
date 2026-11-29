// J maps each rest triangle's two edge vectors to the corresponding posed edges.
export function meshQuality(rest, posed, indices) {
  let minAreaRatio = Infinity, maxAxisRatio = 1, folded = 0, stretched = 0;
  if (!indices.length || indices.length % 3 || rest.length !== posed.length) throw Error('Incomplete mesh');
  for (let i = 0; i < indices.length; i += 3) {
    const [a,b,c] = [2*indices[i], 2*indices[i+1], 2*indices[i+2]];
    const x = rest[b]-rest[a], y = rest[b+1]-rest[a+1];
    const u = rest[c]-rest[a], v = rest[c+1]-rest[a+1];
    const X = posed[b]-posed[a], Y = posed[b+1]-posed[a+1];
    const U = posed[c]-posed[a], V = posed[c+1]-posed[a+1];
    const det = x*v - u*y;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-10) throw Error('Degenerate rest triangle');
    const area = (X*V-U*Y)/det;
    if (!Number.isFinite(area)) throw Error('Nonfinite posed triangle');
    minAreaRatio = Math.min(minAreaRatio, area);
    if (area <= 0) { folded++; continue; }
    const sumSquares = ((X*v-U*y)**2 + (U*x-X*u)**2 + (Y*v-V*y)**2 + (V*x-Y*u)**2)/det**2;
    const axisRatio = (sumSquares + Math.sqrt(Math.max(0,sumSquares**2-4*area**2))) / (2*area);
    maxAxisRatio = Math.max(maxAxisRatio,axisRatio);
    if (axisRatio >= 3) stretched++;
  }
  return {minAreaRatio, maxAxisRatio, folded, stretched};
}

function contains([kind,...xy],x,y) {
  if (kind === 'rect') return x>=xy[0] && y>=xy[1] && x<xy[2] && y<xy[3];
  if (kind === 'ellipse') return ((x-xy[0])/xy[2])**2 + ((y-xy[1])/xy[3])**2 <= 1;
  if (kind !== 'poly') throw Error('Unexpected ROI shape ' + kind);
  let inside = false;
  for (let i=0,j=xy.length-2; i<xy.length; j=i,i+=2) {
    if ((xy[i+1]>y)!==(xy[j+1]>y) && x<(xy[j]-xy[i])*(y-xy[i+1])/(xy[j+1]-xy[i+1])+xy[i]) inside=!inside;
  }
  return inside;
}

export function pixelRegion(shapes, width, height) {
  const region = [];
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    if (shapes.some(shape=>contains(shape,x+.5,y+.5))) region.push(4*(y*width+x));
  }
  if (!region.length) throw Error('Empty pixel landmark');
  return Uint32Array.from(region);
}

export function changedPixels(a,b,region,threshold=0) {
  let count = 0;
  for (const i of region) {
    if (Math.abs(a[i]-b[i])>threshold || Math.abs(a[i+1]-b[i+1])>threshold ||
        Math.abs(a[i+2]-b[i+2])>threshold || Math.abs(a[i+3]-b[i+3])>threshold) count++;
  }
  return count;
}

export function directionChecks(zone,samples) {
  const {press,forward,reverse} = samples;
  if (!press || !forward || !reverse) throw Error('Missing motion checkpoint for ' + zone);
  const sign = zone === 'right' ? -1 : 1;
  const pressProjection = zone === 'head' ? press.y : sign*press.x;
  const forwardProjection = sign*(forward.x-press.x);
  const reverseProjection = sign*(forward.x-reverse.x);
  return {
    pressProjectionPx: Number(pressProjection.toFixed(5)),
    forwardProjectionPx: Number(forwardProjection.toFixed(5)),
    reverseProjectionPx: Number(reverseProjection.toFixed(5)),
    passed: Math.min(pressProjection,forwardProjection,reverseProjection)>.25
  };
}

export const cheekScanRows = [330,335,340,345,350];

// Starting in the central skin, find the first transition toward hair. An
// interpolated colour threshold gives a subpixel crossing in master coordinates.
export function cheekEdges(rgba,width,side,headSkin=null) {
  const direction = side==='left' ? -1 : 1;
  return cheekScanRows.map(y=>{
    const skinMargin = x=>{
      let xx=x, yy=y;
      if(headSkin) {
        const [a,b,c,d,e,f]=headSkin;
        xx=a*(x+.5)+c*(y+.5)+e-.5; yy=b*(x+.5)+d*(y+.5)+f-.5;
      }
      const x0=Math.floor(xx),y0=Math.floor(yy),tx=xx-x0,ty=yy-y0,i=4*(y0*width+x0);
      const channel=k=>(1-ty)*(rgba[i+k]*(1-tx)+rgba[i+4+k]*tx)+ty*(rgba[i+4*width+k]*(1-tx)+rgba[i+4*width+4+k]*tx);
      const r=channel(0),g=channel(1),b=channel(2);
      return Math.min(r-180, g-105, b-75, 112-r+g);
    };
    // Start on bare cheek to exclude the mobile mouth corners near x=285.
    let x=side==='left'?244:332;
    while (x>=145 && x<=425 && skinMargin(x+direction)>0) x+=direction;
    if (x<145 || x>425 || Math.abs(x-285)<40) throw Error('No cheek-to-hair boundary on row '+y);
    const inner=skinMargin(x),outer=skinMargin(x+direction);
    return Number((x+direction*inner/(inner-outer)).toFixed(4));
  });
}

export function contourResponse(side,rest,poses) {
  const sign=side==='left'?1:-1;
  function motion(before,after) {
    const signedPx=after.map((x,i)=>Number(((x-before[i])*sign).toFixed(4)));
    const medianPx=[...signedPx].sort((a,b)=>a-b)[Math.floor(signedPx.length/2)];
    return {signedPx,medianPx,passed:Number.isFinite(medianPx)&&medianPx>=1};
  }
  const press=motion(rest,poses.press);
  const drag=motion(poses.press,poses.forward);
  const relax=motion(poses.reverse,poses.forward);
  return {restX:rest,poseX:poses,press,additionalInwardDrag:drag,relaxAfterReversal:relax,passed:press.passed&&drag.passed&&relax.passed};
}

// Interpolate in the same two triangles per rest grid cell as the foreground pass.
// This measures the local + body composition without reusing the solver's weight formula.
export function bodyProjector(bodyMesh) {
  const xs=[],ys=[];
  for (let i=0;i<bodyMesh.rest.length;i+=2) {
    const x=bodyMesh.rest[i],y=bodyMesh.rest[i+1];
    if(y===0) xs.push(x);
    if(x===0) ys.push(y);
  }
  if(xs.length*ys.length*2!==bodyMesh.rest.length) throw Error('Expected rectangular body mesh');
  function interval(coords,value) {
    let lo=0,hi=coords.length-1;
    while(hi-lo>1) {
      const mid=(lo+hi)>>1;
      if (coords[mid]<=value) lo=mid;
      else hi=mid;
    }
    return lo;
  }
  return (local,posedBody,out)=>{
    for(let i=0;i<local.length;i+=2){
      const x=local[i],y=local[i+1],col=interval(xs,x),row=interval(ys,y);
      const tx=(x-xs[col])/(xs[col+1]-xs[col]),ty=(y-ys[row])/(ys[row+1]-ys[row]);
      const a=2*(row*xs.length+col),b=a+2,c=a+2*xs.length,d=c+2;
      for(let dim=0;dim<2;dim++) out[i+dim]=tx+ty<=1 ?
        posedBody[a+dim]*(1-tx-ty)+posedBody[b+dim]*tx+posedBody[c+dim]*ty :
        posedBody[b+dim]*(1-ty)+posedBody[c+dim]*(1-tx)+posedBody[d+dim]*(tx+ty-1);
    }
    return out;
  };
}
