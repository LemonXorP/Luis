import {createSkeletalRenderer} from '../renderer.mjs';
import {headIdentity,visibleBodyMotion,faceExpression} from './landmarks.mjs';
import {createReplay} from './replay.mjs';
import {bodyProjector,changedPixels,cheekEdges,cheekScanRows,contourResponse,directionChecks,meshQuality,pixelRegion} from './metrics.mjs';

const zones=['head','left','right'];
const fixed=['fingersLeft','fingersRight','sill','background'];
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
export async function sampleRun(trace, shapes, inputStream) {
  const {controls,dispatch}=await createReplay();
  let nextInput=0;
  const width=570,height=475;
  const canvas = document.createElement('canvas');
  const app = await createSkeletalRenderer(canvas);
  const read = document.createElement('canvas'); read.width=width; read.height=height;
  const ctx=read.getContext('2d',{willReadFrequently:true});
  const pixels=()=>ctx.getImageData(0,0,width,height).data;
  const png=new Image(); png.src=new URL('../reference-skin/neutral.png',import.meta.url); await png.decode();
  ctx.drawImage(png,0,0); const restPixels=pixels();
  const regions=Object.fromEntries([...fixed,...zones].map(key=>[key,pixelRegion(shapes[key],width,height)]));
  for (const finger of ['fingersLeft','fingersRight']) {
    regions[finger]=regions[finger].filter(offset=>{
      const y=Math.floor(offset/(4*width)); return y>=419 && y<=428;
    });
    if (!regions[finger].length) throw Error('Empty visible fingertip contact region');
  }
  const regionSizes=Object.fromEntries(Object.entries(regions).map(([k,v])=>[k,v.length]));
  const interior=pixelRegion(shapes.internal,width,height);
  const sides=['left','right'];
  const restEdges=Object.fromEntries(sides.map(z=>[z,cheekEdges(restPixels,width,z)]));
  const poseEdges={left:{},right:{}};
  const meshes=app.meshes;
  if (!['lockLeft','lockRight'].every(name=>meshes.some(m=>m.zone===name && m.indices.length>0))) {
    throw Error('Both independent side-lock meshes must be available for the geometry pass.');
  }
  const topology=meshes.map(m=>({zone:m.zone,vertices:m.rest.length/2,triangles:m.indices.length/3}));
  const checks={}, samples=Object.fromEntries(zones.map(z=>[z,{}])), common=[];
  const check=(id,ok,i)=>{
    const item=checks[id]??={tested:0, failedFrames:[]};
    item.tested++;
    if (!ok) item.failedFrames.push(i);
  };
  const headPatternMax={},bodyMotion={};
  // Track transformed local triangles as well as the actual whole-character support mesh.
  const project=bodyProjector(app.bodyMesh);
  const projected=meshes.map(m=>new Float32Array(m.rest.length));
  const fixedPeak=Object.fromEntries(fixed.map(id=>[id,0]));
  let minArea=1,maxStretch=1, maxLocked=0, maxIdleDelta=0, maxHoldDelta=0, maxNewBlack=0;
  let previousPixels,previousFrame,skeleton,previousAmplitude=0,maxReleaseIncrease=0;
  const releases=[],leaks=[];
  let pending;
  for (const frame of trace.frames) {
    while (nextInput<inputStream.length && inputStream[nextInput].tMs<=frame.tMs+1e-7) {
      const packet=inputStream[nextInput++];
      for (const event of packet.events) dispatch(event,packet.tMs);
    }
    const animation=controls.sample(frame.tMs);
    const pose=app.draw(animation.offsets,animation.dynamics);
    frame.phase=animation.phase;
    frame.offsets=Object.fromEntries(zones.map(zone=>[zone,[animation.offsets[zone].x,animation.offsets[zone].y]]));
    const positions=app.deform(pose);
    const worldVertices=app.deformBody(pose);
    if (canvas.width!==width || canvas.height!==height) throw Error('Unexpected output canvas size');
    ctx.clearRect(0,0,width,height); ctx.drawImage(canvas,0,0); const rendered=pixels();
    if (!skeleton) {
      skeleton=pose.bones.map(({id,parent,locked})=>({id,parent,locked}));
      if (!skeleton.some(b=>b.parent) || !skeleton.some(b=>b.locked)) throw Error('No bone hierarchy or fixed bone');
    }
    for (const bone of pose.bones) if (['root','sill','fingersLeft','fingersRight'].includes(bone.id)) maxLocked=Math.max(maxLocked,Math.hypot(bone.point[0]-bone.rest[0],bone.point[1]-bone.rest[1]));
    check('lockedBones',maxLocked<.001,frame.index);
    let folds=0, stretches=0, amplitude=0;
    for (const [j,mesh] of meshes.entries()) {
      const deformed=positions[j];
      const world=project(deformed,worldVertices,projected[j]);
      const quality=meshQuality(mesh.rest,world,mesh.indices);
      for (let v=0;v<deformed.length;v+=2) {
        amplitude=Math.max(amplitude,Math.hypot(deformed[v]-mesh.rest[v],deformed[v+1]-mesh.rest[v+1]));
      }
      folds+=quality.folded; stretches+=quality.stretched;
      minArea=Math.min(minArea,quality.minAreaRatio); maxStretch=Math.max(maxStretch,quality.maxAxisRatio);
      if (frame.scenario===mesh.zone) {
        const u=frame.tMs - zones.indexOf(mesh.zone)*1800;
        const key=({600:'press',1100:'forward',1500:'reverse'})[u];
        if (key) {
          if (key==='forward') {
            const motion=visibleBodyMotion(restPixels,rendered,pose);
            motion.faceExpression=faceExpression(restPixels,rendered,pose);
            const active=mesh.zone==='left'?'left':'right', opposite=active==='left'?'right':'left';
            const e=motion.faceExpression;
            const eyelids=mesh.zone==='head' ? Math.min(e.leftLidDownPx,e.rightLidDownPx)>1 :
              e[active+'LidDownPx']>e[opposite+'LidDownPx']+.75 && e[opposite+'LidDownPx']>.15;
            const mouth=mesh.zone==='head' ? Math.min(e.leftMouthUpPx,e.rightMouthUpPx)>.1 :
              e[active+'MouthUpPx']>.15;
            check('headLocalLidsAndMouthRespond',eyelids && mouth,frame.index);
            bodyMotion[mesh.zone]=motion;
          }
          if (sides.includes(mesh.zone)) poseEdges[mesh.zone][key]=cheekEdges(rendered,width,mesh.zone,pose.byId.get('skull').skin);
          const localPixelResponse=changedPixels(restPixels,rendered,regions[mesh.zone],2);
          samples[mesh.zone][key]={...meanDisplacement(mesh,positions[j]),localChangedPixels:localPixelResponse,frame:frame.index};
          check('localVisibleResponse',localPixelResponse>8,frame.index);
        }
      }
    }
    const mainMesh=app.bodyMesh;
    const quality=meshQuality(mainMesh.rest,worldVertices,mainMesh.indices);
    folds+=quality.folded;stretches+=quality.stretched;
    minArea=Math.min(minArea,quality.minAreaRatio);maxStretch=Math.max(maxStretch,quality.maxAxisRatio);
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
    check('fixedContactPixelsExact',fixedDiff===0,frame.index);
    const identityErrors=headIdentity(restPixels,rendered,pose);
    for (const [key,error] of Object.entries(identityErrors)) headPatternMax[key]=Math.max(headPatternMax[key]??0,error);
    check('rigidHeadLocalTexture',Object.values(identityErrors).every(e=>e<=3),frame.index);
    // Render has an opaque black background. Limit this test to clearly coloured
    // interior pixels; it detects black leaks, but cannot detect a wrong skin-coloured fill.
    let newBlack=0;
    for (const p of interior) {
      if (Math.max(restPixels[p],restPixels[p+1],restPixels[p+2])<24) continue;
      if (rendered[p+3]<250 || Math.max(rendered[p],rendered[p+1],rendered[p+2])<3) {
        newBlack++;
        if(leaks.length<16) leaks.push({tMs:frame.tMs,x:p/4%width,y:Math.floor(p/4/width),
          rest:[...restPixels.slice(p,p+4)],rendered:[...rendered.slice(p,p+4)]});
      }
    }
    maxNewBlack=Math.max(maxNewBlack,newBlack);
    check('noNewBlackOrTransparentInterior',newBlack===0,frame.index);
    if (frame.scenario==='outside') {
      const expectedPhase=frame.tMs<7600 ? 'outside' : 'idle';
      check('outsideStrokeNeverAcquiresAndStaysNeutral',
        animation.zone===null && animation.phase===expectedPhase && byteDiff(restPixels,rendered)===0,frame.index);
    }
    if (frame.phase==='idle' || frame.phase==='outside') {
      const n=byteDiff(restPixels,rendered); maxIdleDelta=Math.max(maxIdleDelta,n); check('restIsSourceArtwork',n===0,frame.index);
    }
    // The first 300 ms of a contact include settling. Test absolute steady windows,
    // even if a faulty solver would continue to move by tiny increments indefinitely.
    const local=frame.tMs-zones.indexOf(frame.scenario)*1800;
    if (previousFrame && zones.includes(frame.scenario) && local>=500 && local<=600) {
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
  for (const [zone,m] of Object.entries(bodyMotion)) {
    const i=samples[zone].forward.frame;
    check('bothEyesAndStarFollowSkull', [m.leftIris,m.rightIris,m.star].every(p=>p.travelPx>.20 && p.correctionPx<.7) && m.eyeSpacingDriftPx<.7,i);
    check('hairPartingFollows',m.crownParting.travelPx>.25 && m.crownParting.fitMeanRgbError<8,i);
    check('bothShouldersFollow', m.leftShoulder.travelPx>.1 && m.rightShoulder.travelPx>.1,i);
    check('handsShareLoadAboveFixedTips', m.leftWrist.travelPx>.04 && m.rightWrist.travelPx>.04,i);
    const averageEye=(m.leftIris.travelPx+m.rightIris.travelPx)/2;
    const averageShoulder=(m.leftShoulder.travelPx+m.rightShoulder.travelPx)/2;
    check('supportMovesLessThanHead', averageShoulder<averageEye*.9,i);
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
      const posed=app.deform(pose),support=app.deformBody(pose);
      for (let i=0;i<meshes.length;i++) {
        const quality=meshQuality(meshes[i].rest,project(posed[i],support,projected[i]),meshes[i].indices);
        extremes.minAreaRatio=Math.min(extremes.minAreaRatio,quality.minAreaRatio);
        extremes.maxAxisRatio=Math.max(extremes.maxAxisRatio,quality.maxAxisRatio);
        extremes.foldedTriangles+=quality.folded; extremes.stretchedTriangles+=quality.stretched;
      }
      const bodyQ=meshQuality(app.bodyMesh.rest,support,app.bodyMesh.indices);
      extremes.minAreaRatio=Math.min(extremes.minAreaRatio,bodyQ.minAreaRatio);
      extremes.maxAxisRatio=Math.max(extremes.maxAxisRatio,bodyQ.maxAxisRatio);
      extremes.foldedTriangles+=bodyQ.folded;extremes.stretchedTriangles+=bodyQ.stretched;
      extremes.tested++;
    }
  }
  extremes.minAreaRatio=precision(extremes.minAreaRatio); extremes.maxAxisRatio=precision(extremes.maxAxisRatio);
  const passed=extremes.foldedTriangles===0 && extremes.stretchedTriangles===0 && Object.values(checks).every(c=>c.tested>0 && !c.failedFrames.length);
  return {common,summary:{hz:trace.hz,frames:trace.frames.length,extremes,topology,bodyTopology:{vertices:app.bodyMesh.rest.length/2,triangles:app.bodyMesh.indices.length/3},headPatternMax,bodyMotion,skeleton,regionSizes,
    minTriangleAreaRatio:precision(minArea),maxTriangleAxisRatio:precision(maxStretch),maxLockedJointDriftPx:precision(maxLocked),
    interiorMaskPixels:interior.length,maxNewBlackOrTransparentInteriorPixels:maxNewBlack,firstInteriorLeaks:leaks,maxReleaseIncreasePx:precision(maxReleaseIncrease),maxIdleChangedPixels:maxIdleDelta,maxHoldChangedPixels:maxHoldDelta,fixedPeak,samples,directions,cheekScanRows,contours,releases,checks,passed}};
}
