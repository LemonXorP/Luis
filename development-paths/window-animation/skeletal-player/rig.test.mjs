import assert from 'node:assert/strict';
import test from 'node:test';
import {skinVertices, solvePose} from './rig.mjs';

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

test('the cheek pad moves its child while cheek anchors, eyes, hands and window stay fixed', () => {
  const pressed=solvePose(leftPress);
  for (const bone of pressed.bones) {
    if (bone.locked || bone.zone!=='left') assert.deepEqual(bone.point,bone.rest);
  }
  for (const id of ['leftPad','leftInner']) {
    const bone=pressed.byId.get(id);
    assert.ok(bone.point[0]>bone.rest[0]);
    assert.ok(bone.point[1]>bone.rest[1]);
  }
  assert.notDeepEqual(pressed.byId.get('leftInner').skin,pressed.byId.get('leftPad').skin);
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
  const expected=[(pad.rest[0]+pad.point[0])/2,(pad.rest[1]+pad.point[1])/2,...inner.point];
  expected.forEach((v,i)=>assert.ok(Math.abs(out[i+2]-v)<.0001));
  assert.deepEqual(skinVertices(mesh,rest),mesh.rest);
});

test('the authored control envelope bounds external values and invalid input cannot poison the pose', () => {
  assert.deepEqual(solvePose({right:{x:-100,y:100}}).commands.right,[-26,11.8]);
  assert.deepEqual(solvePose({head:{x:100,y:-100}}).commands.head,[23,-6]);
  assert.throws(()=>solvePose({left:{x:NaN,y:0}}),/有限/);
});
