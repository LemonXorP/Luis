const zones=['head','left','right'];
const round=v=>Number(v.toFixed(4));
const vectorStep=(a,b)=>Math.max(...zones.map(z=>Math.hypot(a[z][0]-b[z][0],a[z][1]-b[z][1])));

export function score(trace,rows) {
  const {frames,hz}=trace;
  const fixedPeaks=Object.fromEntries(Object.keys(rows[0].fixed).map(key=>[key,Math.max(...rows.map(r=>r.fixed[key]))]));
  const checks={};
  const check=(id,frames)=>{checks[id]={pass:frames.length===0,failedFrames:frames};};
  const failures=fn=>frames.filter((f,i)=>fn(f,rows[i])).map(f=>f.index);
  check('noMeshFold',failures((_,r)=>r.folded>0));
  check('noPositiveAnisotropyAtLeast3',failures((_,r)=>r.stretched>0));
  check('fixedLandmarksStayPixelExact',failures((_,r)=>Object.values(r.fixed).some(n=>n>0)));
  check('noExposedInteriorAlpha',failures((_,r)=>r.holes>0));
  check('outsideAndIdleAreApprovedPortrait',failures((f,r)=>
    (f.phase==='outside'||f.phase==='idle') && r.neutralChanged!==0));
  // Select by the commanded stationary trajectory, independently of the model.
  // The frame interval crossing the end of the 90 ms side handoff still moves.
  const stableFrames=frames.filter((f,i)=>i>0 && !f.events.length &&
    (f.segment==='hold'||f.segment.endsWith('-hold')) &&
    !(f.scenario==='handoff' && f.segment==='right-hold' && frames[i-1].tMs<6090));
  check('steadyHoldPixelExact',stableFrames.filter(f=>rows[f.index].changedSincePrevious!==0).map(f=>f.index));
  const localPress={}, peakCheckpoint={}, releases=[], edgeFrames=[],moveFrames=[];
  const ids=new Map();
  for (const f of frames) {
    const e=f.events[0];
    if (!e) continue;
    const prev=ids.get(e.id);
    if (e.type==='down') {
      if (zones.includes(f.scenario)) localPress[f.zone]={
        frame:f.index,localChanged:rows[f.index].local[f.zone],
        firstResponseMs:rows[f.index].local[f.zone]>8 ? 0 : null,
      };
      if (f.segment==='handoff') edgeFrames.push(f);
    } else if (e.type==='move' && f.zone && prev) {
      const pointerStep=Math.hypot(e.x-prev.x,e.y-prev.y);
      const offsetStep=vectorStep(f.offsets,frames[f.index-1].offsets);
      // Radial dead zone is a nonexpansive shrink. tanh is 1-Lipschitz.
      const gain=f.zone==='head'?Math.max(23/(.1*trace.width),15/(.085*trace.height))
        :Math.max(16/(.1*trace.width),10/(.085*trace.height));
      const [x,y]=f.offsets[f.zone],[px,py]=frames[f.index-1].offsets[f.zone];
      const projection=(x-px)*(e.x-prev.x)+(y-py)*(e.y-prev.y);
      moveFrames.push({index:f.index,offsetStep,pointerStep,gain,projection,pass:offsetStep<=gain*pointerStep+1e-8});
    } else if ((e.type==='up'||e.type==='cancel') && f.scenario!=='outside') {
      edgeFrames.push(f);
      let end=f.index;
      while (frames[end]?.phase==='release') end++;
      const interrupted=f.scenario==='handoff' && e.type==='up';
      const hasIdle=frames[end]?.phase==='idle';
      const expectedInterruption=!interrupted || (frames[end]?.segment==='handoff' && frames[end]?.tMs===6000);
      const localRows=frames.slice(f.index,hasIdle?end+1:end);
      const amplitude=ff=>Math.max(...zones.map(z=>Math.hypot(...ff.offsets[z])));
      const monotone=localRows.every((ff,k)=>!k||amplitude(ff)<=amplitude(localRows[k-1])+1e-9);
      releases.push({index:f.index,scenario:f.scenario,event:e.type,monotone,interrupted,expectedInterruption,
        firstIdleAndNeutralMs:hasIdle && rows[end].neutralChanged===0 ? round(frames[end].tMs-f.tMs) : null});
    }
    ids.set(e.id,e);
  }
  for (const [ordinal,z] of zones.entries()) {
    const idx=(ordinal*1800+900)*hz/1000;
    const press=localPress[z].frame;
    peakCheckpoint[z]={frame:idx,localChanged:rows[idx].local[z],changedSamplesDuringSweep:rows.slice(press+1,idx+1).filter(r=>r.stepLocal[z]>8).length};
  }
  check('allThreePressesRespond',zones.filter(z=>localPress[z].firstResponseMs!==0).map(z=>localPress[z].frame));
  check('allThreeSweepsRespond',zones.filter(z=>peakCheckpoint[z].localChanged<=8||peakCheckpoint[z].changedSamplesDuringSweep<2).map(z=>peakCheckpoint[z].frame));
  check('releaseAndHandoffNoInstantJump',edgeFrames.filter(f=>f.edgeStepDesignPx>1e-8).map(f=>f.index));
  check('dragStepWithinControllerGain',moveFrames.filter(f=>!f.pass).map(f=>f.index));
  check('dragFollowsStrokeAndReversal',moveFrames.filter(f=>f.projection < -1e-8).map(f=>f.index));
  check('releaseMonotoneAndBackOnTime',releases.filter(r=>!r.monotone||!r.expectedInterruption||!r.interrupted&&
    (r.firstIdleAndNeutralMs===null ||r.firstIdleAndNeutralMs<180 ||r.firstIdleAndNeutralMs>180+1000/hz)).map(r=>r.index));
  check('inactiveCheekPixelExact',failures((f,r)=>
    ['left','right'].some(z=>f.offsets[z].every(v=>v===0) && r.localExact[z]>0)));
  return {pass:Object.values(checks).every(c=>c.pass),checks,
    foldedFrames:checks.noMeshFold.failedFrames.length,stretchedFrames:checks.noPositiveAnisotropyAtLeast3.failedFrames.length,
    peakFoldedTriangles:Math.max(...rows.map(r=>r.folded)),peakStretchedTriangles:Math.max(...rows.map(r=>r.stretched)),
    minimumDeterminant:round(Math.min(...rows.map(r=>r.minDet))),maximumPositiveAnisotropy:round(Math.max(...rows.map(r=>r.maxRatio))),
    fixedPeaks,peakInteriorHoles:Math.max(...rows.map(r=>r.holes)),
    press:localPress,peakCheckpoint,steadyHoldSamples:stableFrames.length,
    maxSteadyHoldChangedPixels:Math.max(0,...stableFrames.map(f=>rows[f.index].changedSincePrevious)),
    steadyPathSamples:moveFrames.length,maxDragStepDesignPx:round(Math.max(...moveFrames.map(f=>f.offsetStep))),
    maxDragGainDesignPxPerCssPx:round(Math.max(...moveFrames.map(f=>f.offsetStep/f.pointerStep))),
    maxInstantReleaseOrHandoffStepDesignPx:round(Math.max(...edgeFrames.map(f=>f.edgeStepDesignPx))),
    releases};
}
