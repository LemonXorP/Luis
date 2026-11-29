import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTrace} from './trace.mjs';
import {score} from './score.mjs';

// These fixtures verify the scorer only. The committed measurements use Chromium.
function fixture(trace) {
  return trace.frames.map((f,i)=>{
    const local=Object.fromEntries(Object.entries(f.offsets).map(([z,xy])=>[z,xy.some(x=>x!==0)?100:0]));
    const stepLocal=Object.fromEntries(Object.keys(local).map(z=>[z,
      i && JSON.stringify(trace.frames[i-1].offsets[z])!==JSON.stringify(f.offsets[z])?100:0]));
    return {fixed:{sill:0},local,localExact:{...local},stepLocal,neutralChanged:Math.max(...Object.values(local)),
      changedSincePrevious:Math.max(...Object.values(stepLocal)),holes:0,folded:0,stretched:0,minDet:1,maxRatio:1};
  });
}

test('30 and 60 Hz produce exactly the same controller samples at shared timestamps',()=>{
  const slow=buildTrace(), fast=buildTrace(60);
  for (const f of slow.frames) {
    const g=fast.frames[f.index*2];
    assert.deepEqual([g.tMs,g.offsets,g.phase,g.zone],[f.tMs,f.offsets,f.phase,f.zone]);
  }
  assert.equal(score(slow,fixture(slow)).pass,true);
});

test('a jittering model and pixels under a stationary pointer fail the hold',()=>{
  const trace=buildTrace(),rows=fixture(trace);
  const i=trace.frames.find(f=>f.segment==='hold').index;
  trace.frames[i].offsets.head[0]+=0.75;
  rows[i].changedSincePrevious=50;
  assert.ok(score(trace,rows).checks.steadyHoldPixelExact.failedFrames.includes(i));
});

test('a canceled owner whose release never settles fails its independent deadline',()=>{
  const trace=buildTrace(),rows=fixture(trace);
  const index=trace.frames.find(f=>f.events[0]?.type==='cancel').index;
  for (const f of trace.frames.slice(index)) f.phase='release';
  assert.ok(score(trace,rows).checks.releaseMonotoneAndBackOnTime.failedFrames.includes(index));
});

test('a frozen frame sequence fails both local response gates',()=>{
  const trace=buildTrace(),rows=fixture(trace);
  for (const r of rows) for (const z of ['head','left','right']) r.local[z]=r.stepLocal[z]=0;
  const {checks}=score(trace,rows);
  assert.equal(checks.allThreePressesRespond.failedFrames.length,3);
  assert.equal(checks.allThreeSweepsRespond.failedFrames.length,3);
});
