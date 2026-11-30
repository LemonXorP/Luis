import assert from 'node:assert/strict';
import test from 'node:test';
import {composeVtuberFrame} from './vtuber-motion.mjs';
import {projectBodyPoint,solvePose} from './rig.mjs';

const rest={phase:'idle',offsets:{},dynamics:{pressure:{head:0,left:0,right:0}}};
const sample=(time,frame=rest)=>composeVtuberFrame(frame,time).dynamics.performance;

test('off and reduced motion preserve the original frame; the actor starts at rest',()=>{
  assert.equal(composeVtuberFrame(rest,1520,{enabled:false}),rest);
  assert.equal(composeVtuberFrame(rest,1520,{reducedMotion:true}),rest);
  assert.deepEqual(solvePose({},composeVtuberFrame(rest,0).dynamics),solvePose({},rest.dynamics));
  assert.equal(rest.dynamics.performance,undefined);
});

test('a seek reproduces the same blink and breath independently of sample rate',()=>{
  const at60=Array.from({length:301},(_,i)=>sample(i*1000/60));
  for(let i=150;i>=0;i--) assert.deepEqual(sample(i*1000/30),at60[2*i]);
  assert.equal(sample(1450).blink,0);
  assert.equal(sample(1520).blink,1);
  assert.equal(sample(1668).blink,0);
  assert.notEqual(sample(1000).breath,sample(1050).breath);
  assert.notEqual(sample(1000).hair,sample(1000).breath);
});

test('eyes turn toward the pressed area, fade with contact, and return to centre',()=>{
  const gaze=(pressure)=>sample(2000,{...rest,dynamics:{pressure}});
  assert(gaze({head:1}).gazeY<0);
  assert(gaze({left:1}).gazeX<0);
  assert(gaze({right:1}).gazeX>0);
  assert.equal(gaze({left:.5}).gazeX,.5*gaze({left:1}).gazeX);
  assert.equal(gaze({}).gazeX,0);
});

test('breathing moves the upper body while the fingers and sill stay fixed',()=>{
  for(const time of [500,900,1500,2800]) {
    const frame=composeVtuberFrame(rest,time);
    const pose=solvePose(frame.offsets,frame.dynamics);
    assert.notEqual(projectBodyPoint(pose,285,220)[1],220);
    for(const point of [[195,427],[371,427],[285,420]])
      assert.deepEqual(projectBodyPoint(pose,...point),point);
  }
});
