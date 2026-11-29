import {createSkeletalRenderer} from '../renderer.mjs';
import {changedPixels,cheekEdges,cheekScanRows,contourResponse,directionChecks,meshQuality,pixelRegion} from './metrics.mjs';

const zones=['head','left','right'];
const fixed=['eyeLeft','eyeRight','starInterior','fingersLeft','fingersRight','sill','background'];
const precision = n => Number(n.toFixed(5));
const point = {head:[274,147,42],left:[222,330,24],right:[356,330,24]};
function meanDisplacement(mesh,posed) {
  const [x,y,r] = point[mesh.zone];
  let dx=0, dy=0, count=0;
  for (let i=0; i<mesh.rest.length; i+=2) {
    if (Math.hypot(mesh.rest[i]-x, mesh.rest[i+1]-y)>r) continue;
    dx += posed[i]-mesh.rest[i];
    dy += posed[i+1]-mesh.rest[i+1]; count++;
  }
  if (!count) throw Error('No vertices in measured force area ' + mesh.zone);
  return {x:precision(dx/count), y:precision(dy/count), vertexCount:count};
}
function byteDiff(a,b) {
  const aa=new Uint32Array(a.buffer,a.byteOffset,a.byteLength/4);
  const bb=new Uint32Array(b.buffer,b.byteOffset,b.byteLength/4);
  let count=0;
  for (let p=0;p<aa.length;p++) if (aa[p]!==bb[p]) count++;
  return count;
}
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
export async function sampleRun(trace, shapes) {
  const width=570,height=475;
  const canvas = document.createElement('canvas');
  const app = await createSkeletalRenderer(canvas);
  const read = document.createElement('canvas'); read.width=width; read.height=height;
  const ctx=read.getContext('2d',{willReadFrequently:true});
  const pixels=()=>ctx.getImageData(0,0,width,height).data;
  const png=new Image(); png.src=new URL('../reference-skin/neutral.png',import.meta.url); await png.decode();
  ctx.drawImage(png,0,0); const restPixels=pixels();
  const regions=Object.fromEntries([...fixed,...zones].map(key=>[key,pixelRegion(shapes[key],width,height)]));
  const regionSizes=Object.fromEntries(Object.entries(regions).map(([k,v])=>[k,v.length]));
  const interior=pixelRegion(shapes.internal,width,height);
  const sides=['left','right'];
  const restEdges=Object.fromEntries(sides.map(z=>[z,cheekEdges(restPixels,width,z)]));
  const poseEdges={left:{},right:{}};
  const meshes=app.meshes;
  const topology=meshes.map(m=>({zone:m.zone,vertices:m.rest.length/2,triangles:m.indices.length/3}));
  const checks={}, samples=Object.fromEntries(zones.map(z=>[z,{}])), common=[];
  const check=(id,ok,i)=>{
    const item=checks[id]??={tested:0, failedFrames:[]};
    item.tested++;
    if (!ok) item.failedFrames.push(i);
  };
  const fixedPeak=Object.fromEntries(fixed.map(id=>[id,0]));
  let minArea=1,maxStretch=1, maxLocked=0, maxIdleDelta=0, maxHoldDelta=0, maxNewBlack=0;
  let previousPixels,previousFrame,skeleton,previousAmplitude=0,maxReleaseIncrease=0;
  const normalizedOffsets = datum=>Object.fromEntries(
    Object.entries(datum).map(([key,[x,y]])=>[key,{x:x/width,y:y/height}])
  );
  const releases=[];
  let pending;
  for (const frame of trace.frames) {
    const pose=app.draw(normalizedOffsets(frame.offsets));
    const positions=app.deform(pose);
    if (canvas.width!==width || canvas.height!==height) throw Error('Unexpected output canvas size');
    ctx.clearRect(0,0,width,height); ctx.drawImage(canvas,0,0); const rendered=pixels();
    if (!skeleton) {
      skeleton=pose.bones.map(({id,parent,locked})=>({id,parent,locked}));
      if (!skeleton.some(b=>b.parent) || !skeleton.some(b=>b.locked)) throw Error('No bone hierarchy or fixed bone');
    }
    for (const bone of pose.bones) if (bone.locked) maxLocked=Math.max(maxLocked,Math.hypot(bone.point[0]-bone.rest[0],bone.point[1]-bone.rest[1]));
    check('lockedBones',maxLocked<.001,frame.index);
    let folds=0, stretches=0, amplitude=0;
    for (const [j,mesh] of meshes.entries()) {
      const deformed=positions[j];
      const quality=meshQuality(mesh.rest,deformed,mesh.indices);
      for (let v=0;v<deformed.length;v+=2) {
        amplitude=Math.max(amplitude,Math.hypot(deformed[v]-mesh.rest[v],deformed[v+1]-mesh.rest[v+1]));
      }
      folds+=quality.folded; stretches+=quality.stretched;
      minArea=Math.min(minArea,quality.minAreaRatio); maxStretch=Math.max(maxStretch,quality.maxAxisRatio);
      if (frame.scenario===mesh.zone) {
        const u=frame.tMs - zones.indexOf(mesh.zone)*1800;
        const key=({200:'press',900:'forward',1400:'reverse'})[u];
        if (key) {
          if (sides.includes(mesh.zone)) poseEdges[mesh.zone][key]=cheekEdges(rendered,width,mesh.zone);
          const localPixelResponse=changedPixels(restPixels,rendered,regions[mesh.zone],2);
          samples[mesh.zone][key]={...meanDisplacement(mesh,positions[j]),localChangedPixels:localPixelResponse,frame:frame.index};
          check('localVisibleResponse',localPixelResponse>8,frame.index);
        }
      }
    }
    if (frame.phase==='release' && previousFrame?.phase==='release') {
      const increase=amplitude-previousAmplitude;
      maxReleaseIncrease=Math.max(maxReleaseIncrease,increase);
      check('releasePeakSkinTravelDecays',increase<=.001,frame.index);
    }
    check('meshOrientation',folds===0,frame.index); check('meshAxisRatioBelow3',stretches===0,frame.index);
    let fixedDiff=0;
    for (const id of fixed) {
      const n=changedPixels(restPixels,rendered,regions[id]);
      fixedPeak[id]=Math.max(fixedPeak[id],n); fixedDiff+=n;
    }
    check('fixedLandmarksPixelExact',fixedDiff===0,frame.index);
    // Render has an opaque black background. Limit this test to clearly coloured
    // interior pixels; it detects black leaks, but cannot detect a wrong skin-coloured fill.
    let newBlack=0;
    for (const p of interior) {
      if (Math.max(restPixels[p],restPixels[p+1],restPixels[p+2])<24) continue;
      if (rendered[p+3]<250 || Math.max(rendered[p],rendered[p+1],rendered[p+2])<3) newBlack++;
    }
    maxNewBlack=Math.max(maxNewBlack,newBlack);
    check('noNewBlackOrTransparentInterior',newBlack===0,frame.index);
    for (const zone of ['left','right']) {
      if (frame.offsets[zone].every(n=>n===0)) check('inactiveCheekPixelExact',changedPixels(restPixels,rendered,regions[zone])===0,frame.index);
    }
    if (frame.phase==='idle' || frame.phase==='outside') {
      const n=byteDiff(restPixels,rendered); maxIdleDelta=Math.max(maxIdleDelta,n); check('restIsSourceArtwork',n===0,frame.index);
    }
    if (previousFrame && previousFrame.phase===frame.phase && ['press','drag'].includes(frame.phase)
        && zones.every(zone=>frame.offsets[zone].every((n,i)=>n===previousFrame.offsets[zone][i]))) {
      const n=byteDiff(previousPixels,rendered); maxHoldDelta=Math.max(maxHoldDelta,n);
      check('heldPosePixelExact',n===0,frame.index);
    }
    if (frame.events.some(e=>['up','cancel'].includes(e.type)) && frame.phase==='release') pending={event:frame.events[0].type, tMs:frame.tMs};
    if (pending && frame.phase!=='release') {
      if (frame.phase==='idle') {
        const ms=frame.tMs-pending.tMs, delta=byteDiff(restPixels,rendered);
        check('releaseReturnsToArtworkOnTime',ms>=180 && ms<=180+1000/trace.hz && delta===0,frame.index);
        releases.push({event:pending.event,delayMs:precision(ms),neutralChangedPixels:delta});
      } else releases.push({event:pending.event,interruptedAfterMs:precision(frame.tMs-pending.tMs)});
      pending=null;
    }
    if ((frame.index*30)%trace.hz===0) common.push(await digest(rendered));
    previousFrame=frame; previousPixels=rendered; previousAmplitude=amplitude;
  }
  const contours=Object.fromEntries(sides.map(z=>[z,contourResponse(z,restEdges[z],poseEdges[z])]));
  for (const z of sides) {
    for (const [measure,phase] of [['press','press'],['additionalInwardDrag','forward'],['relaxAfterReversal','reverse']]) {
      check('visibleCheekContourResponds',contours[z][measure].passed,samples[z][phase].frame);
    }
  }
  const directions=Object.fromEntries(zones.map(z=>[z,directionChecks(z,samples[z])]));
  for (const z of zones) check('skinFollowsForwardAndReverse',directions[z].passed,samples[z].reverse.frame);
  const extremes={tested:0,minAreaRatio:1,maxAxisRatio:1,foldedTriangles:0,stretchedTriangles:0};
  for (const zone of zones) {
    const xs=zone==='head'?[-23,0,23]:zone==='left'?[-6,10,26]:[-26,-10,6];
    const ys=zone==='head'?[-6,9,24]:[-8.2,1.8,11.8];
    for (const x of xs) for (const y of ys) {
      const pose=app.draw({[zone]:{x:x/width,y:y/height}});
      const posed=app.deform(pose);
      for (let i=0;i<meshes.length;i++) {
        const quality=meshQuality(meshes[i].rest,posed[i],meshes[i].indices);
        extremes.minAreaRatio=Math.min(extremes.minAreaRatio,quality.minAreaRatio);
        extremes.maxAxisRatio=Math.max(extremes.maxAxisRatio,quality.maxAxisRatio);
        extremes.foldedTriangles+=quality.folded; extremes.stretchedTriangles+=quality.stretched;
      }
      extremes.tested++;
    }
  }
  extremes.minAreaRatio=precision(extremes.minAreaRatio); extremes.maxAxisRatio=precision(extremes.maxAxisRatio);
  const passed=extremes.foldedTriangles===0 && extremes.stretchedTriangles===0 && Object.values(checks).every(c=>c.tested>0 && !c.failedFrames.length);
  return {common,summary:{hz:trace.hz,frames:trace.frames.length,extremes,topology,skeleton,regionSizes,
    minTriangleAreaRatio:precision(minArea),maxTriangleAxisRatio:precision(maxStretch),maxLockedJointDriftPx:precision(maxLocked),
    interiorMaskPixels:interior.length,maxNewBlackOrTransparentInteriorPixels:maxNewBlack,maxReleaseIncreasePx:precision(maxReleaseIncrease),maxIdleChangedPixels:maxIdleDelta,maxHoldChangedPixels:maxHoldDelta,fixedPeak,samples,directions,cheekScanRows,contours,releases,checks,passed}};
}
