import assert from 'node:assert/strict';
import test from 'node:test';
import {projectBodyPoint, skinVertices, solvePose} from './rig.mjs';
import {createBodyMesh,skinBodyVertices} from './body-rig.mjs';

const leftPress = {left:{x:10/570,y:1.8/475}};
const rest = solvePose();

test('every rest-space skin matrix is the identity; parents precede children', () => {
  const seen = new Set();
  for (const bone of rest.bones) {
    if (bone.parent !== null) assert.ok(seen.has(bone.parent));
    assert.deepEqual(bone.rest,bone.point);
    assert.deepEqual(bone.skin,[1,0,0,1,0,0]);
    seen.add(bone.id);
  }
});

test('the cheek pad deforms in head-local space and the eyes move together on the skull', () => {
  const pressed=solvePose(leftPress);
  for (const bone of pressed.bones) {
    if (bone.locked) assert.deepEqual(bone.point,bone.rest);
    if (!['leftPad','leftInner'].includes(bone.id)) assert.deepEqual(bone.localSkin,[1,0,0,1,0,0]);
  }
  for (const id of ['leftPad','leftInner']) {
    const bone=pressed.byId.get(id);
    assert.ok(bone.localWorld[4]>bone.rest[0] && bone.localWorld[5]>bone.rest[1]);
  }
  for (const id of ['eyeLeft','eyeRight','starClip']) {
    const bone=pressed.byId.get(id), got=projectBodyPoint(pressed,...bone.rest);
    assert.ok(Math.hypot(got[0]-bone.point[0],got[1]-bone.point[1])<1e-8);
  }
  assert.deepEqual(solvePose().bones,rest.bones);
});

test('bound corner remains exact and fractional weights interpolate actual posed joints', () => {
  const mesh={
    joints:['leftPad','leftInner'],
    rest:new Float32Array([250,340,220,329,245,331]),
    weights:new Float32Array([0,0,.5,0,0,1])
  };
  const pressed=solvePose(leftPress), out=skinVertices(mesh,pressed);
  assert.deepEqual(Array.from(out.subarray(0,2)),[250,340]);
  const pad=pressed.byId.get('leftPad'), inner=pressed.byId.get('leftInner');
  const expected=[(pad.rest[0]+pad.localWorld[4])/2,(pad.rest[1]+pad.localWorld[5])/2,inner.localWorld[4],inner.localWorld[5]];
  expected.forEach((v,i)=>assert.ok(Math.abs(out[i+2]-v)<.0001));
  assert.deepEqual(skinVertices(mesh,rest),mesh.rest);
});

test('the authored control envelope bounds external values and invalid input cannot poison the pose', () => {
  assert.deepEqual(solvePose({right:{x:-100,y:100}}).commands.right,[-26,11.8]);
  assert.deepEqual(solvePose({head:{x:100,y:-100}}).commands.head,[23,-6]);
  assert.throws(()=>solvePose({left:{x:NaN,y:0}}),/有限/);
});


test('body triangles transfer load to shoulder and wrist while every grip and sill vertex stays exact', () => {
  const m=createBodyMesh(570,475), p=solvePose(leftPress), out=skinBodyVertices(m,p);
  for(let i=0;i<m.rest.length;i+=2){
    if(m.rest[i+1]<416) continue;
    assert.deepEqual([out[i],out[i+1]],[m.rest[i],m.rest[i+1]]);
  }
  for(const [x,y] of [[240,398],[194,400]]) {
    const [u,v]=projectBodyPoint(p,x,y);
    assert.ok(Math.hypot(x-u,y-v)>.05);
  }
});

test('fringe can keep moving after the crown stops, or settle to the direct authored pose', () => {
  const trailing=solvePose({fringe:{x:8/570,y:0}});
  assert.deepEqual(trailing.byId.get('crown').localSkin,[1,0,0,1,0,0]);
  assert.notDeepEqual(trailing.byId.get('fringeTip').localSkin,[1,0,0,1,0,0]);
  const head={x:8/570,y:2/475};
  assert.deepEqual(solvePose({head,fringe:head}).byId.get('fringeTip').localSkin,
    solvePose({head}).byId.get('fringeTip').localSkin);
});

test('the visible crown follows skull tilt while the frame boundary retains its normal coordinate', () => {
  const pose=solvePose({right:{x:-22/570,y:1.8/475}});
  const crown=projectBodyPoint(pose,292,29);
  assert.ok(crown[0]<292-10);
  const boundary=projectBodyPoint(pose,292,0);
  assert.equal(boundary[1],0);
  const [sx,sy]=projectBodyPoint(pose,328,401),[wx,wy]=projectBodyPoint(pose,371,405);
  assert.ok(Math.hypot(sx-328,sy-401)>3);
  assert.ok(Math.hypot(wx-371,wy-405)>1.25);
});
