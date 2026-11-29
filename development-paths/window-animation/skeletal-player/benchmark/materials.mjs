import {meshQuality} from './metrics.mjs';
import {skinVertices,solvePose} from '../rig.mjs';

// Pixel landmarks are annotated directly on the neutral 570 × 475 portrait.
// Never derive a passing displacement or edge count from the same bone weights.
const width=570;
const locks={
  left:{tip:[179,306,215,327], cheek:[203,311,242,335]},
  right:{tip:[364,306,398,327], cheek:[346,308,380,334]}
};
const bangs=[261,239,325,263];
const noLocks={left:[0,0],right:[0,0]};
const still={body:{},pressure:{head:0,left:0,right:0},hairLocks:noLocks};
const rounded=value=>Number(value.toFixed(3));

function same(a,b,i,limit=0) {
  return a[i+3]===b[i+3] && Math.max(...[0,1,2].map(k=>Math.abs(a[i+k]-b[i+k])))<=limit;
}
function changed(a,b,box,noise=0) {
  let n=0;
  for (let y=box[1];y<box[3];y++) for(let x=box[0];x<box[2];x++) {
    if (!same(a,b,4*(y*width+x),noise)) n++;
  }
  return n;
}
function fullDiff(a,b) {
  const aa=new Uint32Array(a.buffer,a.byteOffset,a.byteLength/4);
  const bb=new Uint32Array(b.buffer,b.byteOffset,b.byteLength/4);
  let n=0;
  for(let i=0;i<aa.length;i++) if(aa[i]!==bb[i]) n++;
  return n;
}
function isSkin(p,i) {
  return p[i+3]>=250 && p[i]>180 && p[i+1]>105 && p[i+2]>75 && p[i]-p[i+1]<112;
}
export function isPaleHairContamination(p,i) {
  return p[i+3]>=48 && p[i]>190 && p[i+1]>155 && p[i+2]>130 && p[i]-p[i+1]<73;
}
function darkHair(p,i) {return p[i]<150 && p[i+1]<90 && p[i+2]<85 && p[i+3]>=250;}

// A newly uncovered region must contain the foreground face painted beneath the
// strand. A black hole, a retained hair outline, or a generic flat skin colour
// differs from the independent face plate and contributes zero clean pixels.
function uncover(before,after,face,box) {
  let darkToSkin=0,matchingFace=0,blackOrClear=0;
  for(let y=box[1];y<box[3];y++) for(let x=box[0];x<box[2];x++) {
    const i=4*(y*width+x);
    if(after[i+3]<250 || Math.max(after[i],after[i+1],after[i+2])<8) blackOrClear++;
    if(!darkHair(before,i) || !isSkin(after,i)) continue;
    darkToSkin++;
    if(isSkin(face,i) && same(after,face,i,4)) matchingFace++;
  }
  return {darkToSkin,matchingFace,blackOrClear};
}

// Walk from the centre of the skin into the sidelong lock. Ignore isolated
// single-texel colour excursions caused by rasterization of the antialias edge.
export function boundaryRuns(samples) {
  const runs=[];
  for (const current of samples) {
    if(runs.length && runs.at(-1).skin===current) runs.at(-1).length++;
    else runs.push({skin:current,length:1});
  }
  const stable=runs.filter(run=>run.length>=2).map(run=>run.skin);
  return stable.filter((s,i)=>!i || s!==stable[i-1]);
}
function duplicateEdges(image,side) {
  const noisyRows=[];
  for(const y of [309,311,313,315]) {
    const s=[];
    // Ignore the three freckles well inside the right cheek and the outside ear.
    const inner=side==='left'?218:379,outer=side==='left'?172:404,sign=side==='left'?-1:1;
    for(let x=inner;sign*(outer-x)>=0;x+=sign) s.push(isSkin(image,4*(y*width+x)));
    const runs=boundaryRuns(s);
    if(runs.length!==2 || !runs[0] || runs[1]) noisyRows.push(y);
  }
  return noisyRows;
}

// Track the same diagonal curl/skin edge in head-local coordinates. Comparing a
// normal rub with only lock motion disabled removes head tilt and cheek compression.
function edgeInHead(image,side,m,y) {
  const sign=side==='left'?-1:1,inner=side==='left'?226:360,outer=side==='left'?168:409;
  function margin(x) {
    const tx=m[0]*(x+.5)+m[2]*(y+.5)+m[4]-.5,ty=m[1]*(x+.5)+m[3]*(y+.5)+m[5]-.5;
    const a=Math.floor(tx),b=Math.floor(ty),fx=tx-a,fy=ty-b;
    const i=4*(b*width+a);
    const at=k=>((1-fx)*image[i+k]+fx*image[i+k+4])*(1-fy)+((1-fx)*image[i+k+4*width]+fx*image[i+k+4*width+4])*fy;
    return Math.min(at(0)-180,at(1)-105,at(2)-75,112-at(0)+at(1));
  }
  for(let x=inner;x!==outer;x+=sign) {
    const inside=margin(x),outside=margin(x+sign);
    if(inside>0 && outside<=0) return x+sign*inside/(inside-outside);
  }
  return null;
}
function edgeShift(normal,ablated,side,transform) {
  const rows=[307,309,311,313].map(y=>{
    const a=edgeInHead(normal,side,transform,y),b=edgeInHead(ablated,side,transform,y);
    return a===null || b===null?null:rounded(a-b);
  });
  if(rows.some(v=>v===null)) return {signedRowShifts:rows,medianPx:null};
  const ordered=[...rows].sort((a,b)=>a-b);
  return {signedRowShifts:rows,medianPx:rounded((ordered[1]+ordered[2])/2)};
}

export async function materialSeparation(base='') {
  const {createSkeletalRenderer}=await import(base+'/skeletal-player/renderer.mjs');
  const canvas=document.createElement('canvas'),app=await createSkeletalRenderer(canvas);
  const ctx=canvas.getContext('2d');
  const render=(offsets={},dynamics=still,view='composite')=>{
    app.draw(offsets,dynamics,view);
    return ctx.getImageData(0,0,canvas.width,canvas.height).data;
  };
  const shot=(offsets,dynamics)=>Object.fromEntries(['composite','face','hair'].map(view=>[view,render(offsets,dynamics,view)]));
  const ref=shot({},still);
  const checks={},measurements={};
  // Recompose the delivered PNGs independently of the player's neutral shortcut
  // and correction map. Large residuals otherwise become stationary outlines.
  if (app.meshes.some(m=>m.zone==='lockLeft')) {
    const audit=document.createElement('canvas');audit.width=canvas.width;audit.height=canvas.height;
    const paint=audit.getContext('2d',{willReadFrequently:true});
    const images={};
    for(const name of ['stage','rear','face','shadow','front','lashes']) {
      const img=new Image();
      img.src=base+'/skeletal-player/reference-skin/hair-'+name+'.png';await img.decode();
      images[name]=img;
    }
    const face=document.createElement('canvas');face.width=canvas.width;face.height=canvas.height;
    const faceCtx=face.getContext('2d');
    faceCtx.drawImage(images.face,0,0);
    faceCtx.globalCompositeOperation='source-atop';faceCtx.drawImage(images.shadow,0,0);
    for(const layer of [images.stage,images.rear,face,images.front,images.lashes]) paint.drawImage(layer,0,0);
    const stack=paint.getImageData(0,0,audit.width,audit.height).data;
    let maxChannelDifference=0,overThree=0;const firstLargeResiduals=[];
    for(let p=0;p<stack.length;p+=4) {
      const d=Math.max(...[0,1,2,3].map(k=>Math.abs(stack[p+k]-ref.composite[p+k])));
      maxChannelDifference=Math.max(maxChannelDifference,d);
      if(d>3) {
        overThree++;
        if(firstLargeResiduals.length<6) firstLargeResiduals.push({x:p/4%width,y:Math.floor(p/4/width),reference:[...ref.composite.slice(p,p+4)],stack:[...stack.slice(p,p+4)]});
      }
    }
    measurements.rawRestStack={maxChannelDifference,pixelsOverThree:overThree,firstLargeResiduals};
  }
  checks.rawStackMatchesArtwork=(measurements.rawRestStack?.pixelsOverThree===0);
  const blank=4*(39*width+40);
  checks.isolatedPlatesHaveTransparentSurround=ref.face[blank+3]===0 && ref.hair[blank+3]===0;
  // A direct neutral shortcut must join the first subpixel pose without a pop.
  // Use a free hanging lock so the production compositing pass really executes.
  const justMoving=render({},{...still,hairLocks:{...noLocks,left:[.001,0]}});
  let maxFirstStep=0,stepOverThree=0;
  for(let i=0;i<ref.composite.length;i+=4) {
    const d=Math.max(...[0,1,2,3].map(k=>Math.abs(justMoving[i+k]-ref.composite[i+k])));
    maxFirstStep=Math.max(maxFirstStep,d); if(d>3) stepOverThree++;
  }
  measurements.subpixelOnset={lockStepPx:.001,maxChannelDifference:maxFirstStep,pixelsOverThree:stepOverThree};
  checks.compositeEntersSubpixelPoseContinuously=stepOverThree===0;
  const foreheadAreas=[[260,145,314,185],[260,191,315,227],[270,249,306,259],[334,177,344,190],[201,183,211,195]];
  let tested=0,nonSkinPixels=0,largestGreenStep=0;
  for(const [x0,y0,x1,y1] of foreheadAreas) for(let y=y0;y<y1;y++) for(let x=x0;x<x1;x++) {
    const p=4*(y*width+x); tested++; if(!isSkin(ref.face,p)) nonSkinPixels++;
    if(x>x0) largestGreenStep=Math.max(largestGreenStep,Math.abs(ref.face[p+1]-ref.face[p-3]));
    if(y>y0) largestGreenStep=Math.max(largestGreenStep,Math.abs(ref.face[p+1]-ref.face[p-4*width+1]));
  }
  measurements.forehead={areas:foreheadAreas,pixels:tested,nonSkinPixels,largestGreenStep};
  checks.clearSkinBetweenBangsAndBrows=nonSkinPixels===0 && largestGreenStep<30;
  const noseArea=[281,298,294,316];let maxAlpha=0;
  for(let y=noseArea[1];y<noseArea[3];y++) for(let x=noseArea[0];x<noseArea[2];x++) maxAlpha=Math.max(maxAlpha,ref.hair[4*(y*width+x)+3]);
  measurements.hairFaceOpening={noseArea,maximumAlpha:maxAlpha};
  checks.hairShowsFaceOpening=maxAlpha===0;
  // This lock border contains chestnut and copper pigment. The bright cream
  // star lies outside this box. A pale skin fringe glows on a dark inspector.
  const hairline=[197,184,376,258];
  let brightSkinPixels=0;
  for(let y=hairline[1];y<hairline[3];y++) for(let x=hairline[0];x<hairline[2];x++) {
    const i=4*(y*width+x);
    if(isPaleHairContamination(ref.hair,i)) brightSkinPixels++;
  }
  measurements.hairlineSkinSpill={box:hairline,brightSkinPixels};
  checks.noSkinColouredHairHalo=brightSkinPixels===0;
  const hiddenSkinSamples=[[287,246],[289,240],[282,251],[193,318],[190,317],[383,319]];
  measurements.underpaintSamples=hiddenSkinSamples.map(([x,y])=>{
    const i=4*(y*width+x);
    return {x,y,compositeRgba:[...ref.composite.slice(i,i+4)],faceRgba:[...ref.face.slice(i,i+4)]};
  });
  checks.skinContinuesBehindHair=hiddenSkinSamples.every(([x,y])=>{
    const i=4*(y*width+x);
    return isSkin(ref.face,i) && !isSkin(ref.composite,i);
  });
  // Verified lash-only texels. Hair here leaves a second stationary eyelid as
  // soon as the facial expression lowers the real upper lid on the face plate.
  const lashOnly=[[209,244],[228,244],[201,246],[242,250],[244,251],[245,252]];
  measurements.eyelidHairResidue=lashOnly.map(([x,y])=>({x,y,hairAlpha:ref.hair[4*(y*width+x)+3]}));
  checks.noEyelashInkOnHair=measurements.eyelidHairResidue.every(p=>p.hairAlpha<5);
  const exposedEyeBoxes=[[215,275,237,292],[339,275,364,292]];
  checks.visibleIrisBelongsToFace=exposedEyeBoxes.every(box=>changed(ref.face,ref.composite,box,3)===0);
  for(const [side,{tip,cheek}] of Object.entries(locks)) {
    const sign=side==='left'?1:-1;
    const other=side==='left'?'right':'left';
    // This isolates the two real draw branches. Both samples use identical facial
    // pressure, root and head pose; only one independent side lock changes.
    const move=(x,y)=>shot({},{...still,hairLocks:{...noLocks,[side]:[sign*x,y]}});
    const inward=move(5,1.5),outward=move(-5,-1.5);
    const skin=shot({[side]:{x:sign*24/width,y:3/475}},still);
    const result={
      facePixelsWhenLockOnly:fullDiff(inward.face,outward.face),
      oppositeLockPixelsWhenLockOnly:changed(inward.hair,outward.hair,locks[other].tip),
      lockTexturePixelsWhenLockOnly:changed(inward.hair,outward.hair,tip,3),
      compositeTipPixelsWhenLockOnly:changed(inward.composite,outward.composite,tip,3),
      hairPixelsWhenCheekOnly:fullDiff(skin.hair,ref.hair),
      cheekTexturePixelsWhenCheekOnly:changed(skin.face,ref.face,cheek,3),
      cheekCompositePixelsWhenCheekOnly:changed(skin.composite,ref.composite,cheek,3),
      outwardReveal:uncover(inward.composite,outward.composite,ref.face,tip),
      rowsWithExtraOrMissingContour:[...new Set([...duplicateEdges(inward.composite,side),...duplicateEdges(outward.composite,side)])],
    };
    const gesture={[side]:{x:sign*22/width,y:1.8/475}};
    const pose=app.draw(gesture);
    const matrix=pose.byId.get('skull').skin;
    const normal=render(gesture,{}),ablation=render(gesture,{hairLocks:noLocks});
    result.rubWithBody={
      nearSideLock:edgeShift(normal,ablation,side,matrix),
      farSideLock:edgeShift(normal,ablation,other,matrix),
    };
    const near=result.rubWithBody.nearSideLock.medianPx,far=result.rubWithBody.farSideLock.medianPx;
    checks[side+'NaturalRubMovesNearLockMore']=near!==null && far!==null && sign*near>.5 && Math.abs(near)>Math.abs(far)+.3;
    measurements[side]=result;
    checks[side+'LockIndependent']=result.facePixelsWhenLockOnly===0 && result.oppositeLockPixelsWhenLockOnly===0 &&
      result.lockTexturePixelsWhenLockOnly>24 && result.compositeTipPixelsWhenLockOnly>24;
    checks[side+'CheekIndependent']=result.hairPixelsWhenCheekOnly===0 && result.cheekTexturePixelsWhenCheekOnly>24 &&
      result.cheekCompositePixelsWhenCheekOnly>24;
    checks[side+'RevealsPaintedSkin']=result.outwardReveal.matchingFace>=8 && !result.outwardReveal.blackOrClear;
    checks[side+'SingleInkBoundary']=result.rowsWithExtraOrMissingContour.length===0;
  }
  const head=dx=>shot({head:{x:dx/570,y:8/475},fringe:{x:dx/570,y:8/475}},still);
  const a=head(-23),b=head(23),forelock={
    facePixelsWhenHairOnly:fullDiff(a.face,b.face),
    hairPixelsInFringeTip:changed(a.hair,b.hair,bangs,3),
    untouchedLeftIrisPixels:changed(a.composite,b.composite,[212,275,241,295]),
    untouchedRightIrisPixels:changed(a.composite,b.composite,[334,275,364,295]),
    leftToRight:uncover(a.composite,b.composite,ref.face,bangs),
    rightToLeft:uncover(b.composite,a.composite,ref.face,bangs),
  };
  measurements.forelock=forelock;
  checks.forelockSlidesOverFace=forelock.facePixelsWhenHairOnly===0 && forelock.hairPixelsInFringeTip>24 &&
    !forelock.untouchedLeftIrisPixels && !forelock.untouchedRightIrisPixels;
  checks.bangsRevealUnderpainting=[forelock.leftToRight,forelock.rightToLeft].every(r=>r.matchingFace>=8 && r.blackOrClear===0);
  const lockMeshes=app.meshes.filter(m=>m.zone==='lockLeft'||m.zone==='lockRight');
  const lockEnvelope={posePairs:0,trianglesPerPair:lockMeshes.reduce((n,m)=>n+m.indices.length/3,0),
    minAreaRatio:null,maxAxisRatio:null,foldedOrStretched:0};
  if(lockMeshes.length===2) {
    const positions=[-6,0,6].flatMap(x=>[-4,0,4].map(y=>[x,y]));
    let min=Infinity,max=1;
    for(const left of positions) for(const right of positions) {
      const pose=solvePose({},{...still,hairLocks:{left,right}});
      for(const m of lockMeshes) {
        const q=meshQuality(m.rest,skinVertices(m,pose),m.indices);
        min=Math.min(min,q.minAreaRatio); max=Math.max(max,q.maxAxisRatio);
        lockEnvelope.foldedOrStretched+=q.folded+q.stretched;
      }
      lockEnvelope.posePairs++;
    }
    lockEnvelope.minAreaRatio=rounded(min);lockEnvelope.maxAxisRatio=rounded(max);
  }
  measurements.lockEnvelope=lockEnvelope;
  checks.lockEnvelopeBounded=lockEnvelope.posePairs===81 && !lockEnvelope.foldedOrStretched;
  const end=shot({},still);
  checks.neutralRestored=['composite','hair','face'].every(v=>fullDiff(ref[v],end[v])===0);
  return {method:'Fixed head, body and expression. At each identical pose read actual composite, hair and face RGBA. Opposite lock and cheek-only controls; eight side-lock profiles and both directions of forehead reveal. Distances use the 570 × 475 artwork.',
    authoredProbe:{sideLocksDesignPx:[[5,1.5],[-5,-1.5]],cheekDesignPx:[24,3],fringeDesignPx:[[-23,8],[23,8]],locks,bangs},
    measurements,checks,passed:Object.values(checks).every(Boolean)};
}
