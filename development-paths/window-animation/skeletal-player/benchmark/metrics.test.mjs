import {test} from 'node:test';
import assert from 'node:assert/strict';
import {meshQuality, pixelRegion, changedPixels, directionChecks} from './metrics.mjs';

const rest = [0,0,2,0,0,2], indices = [0,1,2];
test('rotation preserves shape, reflection folds and 4:1 stretch fails',()=>{
  const rigid = meshQuality(rest,[2,1,2,3,0,1],indices);
  assert.deepEqual(rigid,{minAreaRatio:1,maxAxisRatio:1,folded:0,stretched:0});
  assert.equal(meshQuality(rest,[0,0,-2,0,0,2],indices).folded,1);
  assert.equal(meshQuality(rest,[0,0,8,0,0,2],indices).stretched,1);
});
test('one corrupted landmark pixel causes a fixed-region failure',()=>{
  const region = pixelRegion([['rect',0,0,1,2]],2,2);
  const a = new Uint8Array(16), b = a.slice(); b[4] = 10;
  assert.equal(changedPixels(a,b,region),0); b[8]=1;
  assert.equal(changedPixels(a,b,region),1);
});
test('a frozen rig or reverse-only cheek fails the response criterion',()=>{
  const point = x=>({x,y:0});
  assert.equal(directionChecks('right',{press:point(-1),forward:point(-2),reverse:point(0)}).passed,true);
  assert.equal(directionChecks('left',{press:point(0),forward:point(0),reverse:point(0)}).passed,false);
  assert.equal(directionChecks('left',{press:point(1),forward:point(-2),reverse:point(2)}).passed,false);
});

test('moving a cheek mark alone fails the edge gate; left and right inward/outward skin crossings pass',async()=>{
  const {cheekEdges,contourResponse,cheekScanRows}=await import('./metrics.mjs');
  function image(left,right,mark) {
    const bytes=new Uint8ClampedArray(570*475*4);
    for (const y of cheekScanRows) for (let x=0;x<570;x++) {
      const i=4*(y*570+x);
      bytes.set(x<left || x>right ? [88,45,42,255] : x===mark ? [238,172,162,255] : [249,210,198,255],i);
    }
    return bytes;
  }
  const neutral=image(190,380,210), internalChange=image(190,380,217);
  const pressed=image(192,378,215), peak=image(195,375,216);
  for (const side of ['left','right']) {
    const edge=img=>cheekEdges(img,570,side);
    const frozen=edge(internalChange);
    assert.equal(contourResponse(side,edge(neutral),{press:frozen,forward:frozen,reverse:frozen}).passed,false);
    assert.equal(contourResponse(side,edge(neutral),{press:edge(pressed),forward:edge(peak),reverse:edge(pressed)}).passed,true);
  }
});

test('eye/star identity is measured in head coordinates: rigid translation preserves the texture; freezing it fails',async()=>{
  const {headIdentity}=await import('./landmarks.mjs');
  const width=570,height=475,ref=new Uint8ClampedArray(width*height*4),shifted=new Uint8ClampedArray(ref.length);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const i=4*(y*width+x);
    const value=(17*x+29*y)%256; ref.set([value,255-value,value,255],i);
  }
  for(let y=1;y<height;y++) shifted.set(ref.subarray(4*(y-1)*width,4*(y*width-2)),4*(y*width+2));
  const pose={byId:new Map([['skull',{skin:[1,0,0,1,2,1]}]])};
  assert(Object.values(headIdentity(ref,shifted,pose)).every(x=>x===0));
  assert(Object.values(headIdentity(ref,ref,pose)).every(x=>x>3));
});
