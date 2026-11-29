// Build a clean exterior plate from observed background pixels. The retargeted
// semi-transparent outline contains hair colour even in the background layer.
// Include a small neighbourhood in the moving textured surface and extend nearby
// verified background behind it, so the old hairline cannot survive as a second edge.
export function prepareBackground(foreground,background,width,height) {
  const length=width*height, dist=new Uint8Array(length), support=new Uint8Array(length);
  for(let p=0;p<length;p++) dist[p]=foreground[4*p+3] ? 0 : 16;
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const p=y*width+x;
    if(x) dist[p]=Math.min(dist[p],1+dist[p-1]);
    if(y) dist[p]=Math.min(dist[p],1+dist[p-width]);
  }
  for(let y=height-1;y>=0;y--) for(let x=width-1;x>=0;x--) {
    const p=y*width+x;
    if(x<width-1) dist[p]=Math.min(dist[p],1+dist[p+1]);
    if(y<height-1) dist[p]=Math.min(dist[p],1+dist[p+width]);
    support[p]=Number(dist[p]<=4);
  }
  const seen=new Uint8Array(length), queue=new Int32Array(length);
  let next=0,end=0;
  for(let i=0;i<length;i++) if(!support[i]) {seen[i]=1;queue[end++]=i;}
  function propagate(p,n){
    if(seen[n]) return;
    seen[n]=1;queue[end++]=n;
    const a=4*p,b=4*n;
    background[b]=background[a];background[b+1]=background[a+1];background[b+2]=background[a+2];
  }
  while(next<end){
    const p=queue[next++],x=p%width,y=Math.floor(p/width);
    if(x>0) propagate(p,p-1); if(x<width-1) propagate(p,p+1);
    if(y>0) propagate(p,p-width); if(y<height-1) propagate(p,p+width);
  }
  return support;
}

// Resample the opaque assembled portrait once. Adjacent head, collar and wrist
// triangles share UVs; drawing separate clipped canvas triangles would leave AA seams.
export function createBodyPainter(ctx,width,height,mesh,coverage,background) {
  const target=ctx.createImageData(width,height);
  const {indices,rest}=mesh;
  return (source,posed,transparent=false)=>{
    const src=source.data,dst=target.data;
    dst.set(src);
    for(let k=0;k<indices.length;k+=3) {
      const a=2*indices[k], b=2*indices[k+1], c=2*indices[k+2];
      const x0=posed[a], y0=posed[a+1], x1=posed[b], y1=posed[b+1], x2=posed[c], y2=posed[c+1];
      if(x0===rest[a] && y0===rest[a+1] && x1===rest[b] && y1===rest[b+1] &&
         x2===rest[c] && y2===rest[c+1]) continue;
      const abx=x1-x0,aby=y1-y0,acx=x2-x0,acy=y2-y0;
      const det=abx*acy-aby*acx;
      if (!(det>0)) throw Error('全身骨骼三角形翻折');
      const xMin=Math.max(0,Math.ceil(Math.min(x0,x1,x2)-.5)),xMax=Math.min(width-1,Math.floor(Math.max(x0,x1,x2)-.5));
      const yMin=Math.max(0,Math.ceil(Math.min(y0,y1,y2)-.5)),yMax=Math.min(height-1,Math.floor(Math.max(y0,y1,y2)-.5));
      const du=acy/det,dv=-aby/det;
      const ax=rest[a],ay=rest[a+1],bx=rest[b]-ax,by=rest[b+1]-ay,cx=rest[c]-ax,cy=rest[c+1]-ay;
      for(let y=yMin;y<=yMax;y++) {
        const fromY=y+.5-y0, fromX=xMin+.5-x0;
        let u=(fromX*acy-fromY*acx)/det, v=(abx*fromY-aby*fromX)/det;
        for(let x=xMin; x<=xMax; x++,u+=du,v+=dv) {
          if (u<-.000001 || v<-.000001 || u+v>1.000001) continue;
          const sx=ax+u*bx+v*cx-.5, sy=ay+u*by+v*cy-.5;
          const ix=Math.floor(sx),iy=Math.floor(sy);
          const off=4*(iy*width+ix),out=4*(y*width+x);
          // Only the character passes through the body mesh. A screenshot may
          // contain noise or UI in the dark surround; its background plate stays fixed.
          const pixel=iy*width+ix;
          if (!transparent && !(coverage[pixel] || coverage[pixel+1] || coverage[pixel+width] || coverage[pixel+width+1])) {
            if (coverage[y*width+x]) {
              dst[out]=background[out];dst[out+1]=background[out+1];dst[out+2]=background[out+2];
            }
            continue;
          }
          const fx=sx-ix,fy=sy-iy;
          const w0=(1-fx)*(1-fy),w1=fx*(1-fy),w2=(1-fx)*fy,w3=fx*fy;
          if (transparent) {
            const row=4*width;
            const a=w0*src[off+3],b=w1*src[off+7],c=w2*src[off+row+3],d=w3*src[off+row+7];
            const alpha=a+b+c+d;
            dst[out+3]=alpha;
            for(let ch=0;ch<3;ch++){
              const q=off+ch;
              dst[out+ch]=alpha>0?(src[q]*a+src[q+4]*b+src[q+row]*c+src[q+row+4]*d)/alpha:0;
            }
            continue;
          }
          for(let ch=0;ch<3;ch++) {
            const p=off+ch;
            dst[out+ch]=src[p]*w0+src[p+4]*w1+src[p+4*width]*w2+src[p+4*width+4]*w3;
          }
        }
      }
    }
    ctx.putImageData(target,0,0);
  };
}
