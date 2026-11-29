import {createReplay} from './replay.mjs';

const zones=['head','left','right'];
const centers={head:[120,24],left:[28,125],right:[212,125]};
const round=v=>Number(v.toFixed(4));
const norm=v=>Math.hypot(...v);
const difference=(a,b)=>a.map((v,i)=>v-b[i]);
const origin=[0,0];
const halfTick=(data,plateau,fraction)=>data.find(entry=>entry.value>=plateau*fraction)?.tMs ?? null;
function stageResponse(rows,field,start,plateau,base) {
  const initial=base===null?origin:rows[base][field];
  const curve=rows.slice(start,plateau+1).map((r,j)=>({tMs:round(j*1000/60),value:norm(difference(r[field],initial))}));
  const total=curve.at(-1).value;
  return {travelPx:round(total),eventFraction:total?round(curve[0].value/total):null,
    first16msFraction:total?round(curve[1].value/total):null,at100msFraction:total?round(curve[6].value/total):null,
    halfTimeMs:total?halfTick(curve,total,.50):null,ninetyTimeMs:total?halfTick(curve,total,.90):null,
    valuesPx:curve.map(x=>round(x.value))};
}
function vectorRelativeToParent(pose,id) {
  const child=pose.byId.get(id), parent=pose.byId.get(child.parent);
  const [a,b,c,d,e,f]=parent.skin,[x,y]=child.rest;
  // Cancel the parent's rigid motion: even a frozen tip would move in world coordinates.
  return [child.point[0]-(a*x+c*y+e), child.point[1]-(b*x+d*y+f)];
}
function boneVector(pose,id) {
  const b=pose.byId.get(id);
  return difference(b.point,b.rest);
}
export async function contactResponse(base) {
  const {createSkeletalRenderer}=await import(base+'/skeletal-player/renderer.mjs');
  const app=await createSkeletalRenderer(document.createElement('canvas'));
  const cases={};
  for (const zone of zones) {
    const {controls,dispatch}=await createReplay(base);
    const rows=[],sign=zone==='right'?-1:1,[ox,oy]=centers[zone];
    for (let tick=0;tick<=100;tick++) {
      const time=tick*1000/60;
      const feed=(type,dx)=>dispatch({type,id:1,x:ox+dx*sign,y:oy},time);
      if(tick===12) feed('down',0);
      if(tick>36 && tick<=54) feed('move',(tick-36)*30/18);
      if(tick===66) feed('move',22); // One 8 CSS-pixel reversal packet after a stationary dwell.
      if(tick===84) feed('up',22);
      const frame=controls.sample(time);
      const pose=app.draw(frame.offsets,frame.dynamics);
      const meshIndex=app.meshes.findIndex(m=>m.zone===zone);
      const mesh=app.meshes[meshIndex],vertices=app.deform(pose)[meshIndex];
      const [cx,cy,r]=zone==='head'?[274,147,42]:[zone==='left'?222:356,330,24];
      let x=0,y=0,n=0;
      for(let i=0;i<vertices.length;i+=2) {
        if(Math.hypot(mesh.rest[i]-cx,mesh.rest[i+1]-cy)>r) continue;
        x+=vertices[i]-mesh.rest[i]; y+=vertices[i+1]-mesh.rest[i+1]; n++;
      }
      if(!n) throw Error('Empty local skin sample');
      rows.push({skin:[x/n,y/n],crown:vectorRelativeToParent(pose,'crown'),tip:vectorRelativeToParent(pose,'fringeTip'),
        skull:boneVector(pose,'skull'),shoulder:pose.byId.has('shoulderLeft')?boneVector(pose,'shoulderLeft'):origin});
    }
    const press=stageResponse(rows,'skin',12,36,null);
    const reverse=stageResponse(rows,'skin',66,83,65);
    const release=stageResponse(rows,'skin',84,96,83);
    const skull=stageResponse(rows,'skull',12,36,null);
    const checks={
      gradualPress:press.travelPx>.25 && press.eventFraction<.01 && press.first16msFraction>0 &&
        press.first16msFraction<.5 && press.at100msFraction>.5,
      smoothReversal:reverse.travelPx>.25 && reverse.eventFraction<.05 && reverse.first16msFraction>0 &&
        reverse.first16msFraction<.7 && reverse.at100msFraction>.65,
      continuousRelease:release.travelPx>.25 && release.eventFraction<.01 &&
        release.first16msFraction<.50 && release.ninetyTimeMs>=50 && release.ninetyTimeMs<=185
    };
    const shoulder=stageResponse(rows,'shoulder',12,36,null);
    const skullRelease=stageResponse(rows,'skull',84,96,83);
    const secondary={skull,shoulder,skullRelease};
    checks.staggeredRelease=skullRelease.travelPx>.1 && skullRelease.halfTimeMs>release.halfTimeMs;
    checks.delayedHeadLoad=skull.travelPx>.1 && skull.halfTimeMs>=press.halfTimeMs+16.65 && skull.halfTimeMs<=150;
    // The shoulders share the torso's slower time channel; they may share the head's half-time.
    checks.shoulderLoad=shoulder.travelPx>.03 && shoulder.halfTimeMs>press.halfTimeMs && shoulder.halfTimeMs<=150;
    if(zone==='head'){
      const crown=stageResponse(rows,'crown',12,36,null),forelockRelative=stageResponse(rows,'tip',12,36,null);
      const lag=forelockRelative.halfTimeMs-crown.halfTimeMs;
      const crownRelease=stageResponse(rows,'crown',84,96,83),forelockRelease=stageResponse(rows,'tip',84,96,83);
      Object.assign(secondary,{crown,forelockRelative,halfTravelLagMs:round(lag),crownRelease,forelockRelease});
      // Front-hair vertices mix crown and tip. Compare the isolated crown to the body,
      // then the isolated forelock to the body, when checking the release sequence.
      checks.staggeredRelease=skullRelease.travelPx>.1 && skullRelease.halfTimeMs>crownRelease.halfTimeMs;
      checks.hairSettlesLast=forelockRelease.travelPx>.1 && forelockRelease.halfTimeMs>skullRelease.halfTimeMs;
      checks.distinctTipFollow=forelockRelative.travelPx>.1 && crown.travelPx>.2 && lag>=1000/60-.01 && lag<=100;
    }
    cases[zone]={press,reverse,release,secondary,checks};
  }
  return {input:'Fixed 60 Hz input: 400 ms press hold; 300 ms inward drag over 30 CSS px; dwell; reverse 8 CSS px in one input packet; hold; release. Numeric series are actual skinned mean displacement, sampled every 16.67 ms.',
    cases,passed:Object.values(cases).every(s=>Object.values(s.checks).every(Boolean))};
}
