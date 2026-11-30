// Drive the actual controller through two different paths inside the same cheek.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {CharacterTouchModel} from '../../gesture.mjs';
import {composeVtuberFrame} from '../../vtuber-motion.mjs';
import {solvePose, projectBodyPoint} from '../../rig.mjs';

const {touchZones} = JSON.parse(await readFile(new URL('../../../examples/apricot/character.json', import.meta.url)));
const rect = {left:0, top:0, width:570, height:475};
const scenarios = [
  {name:'left cheek, drag right', from:[210,326], to:[245,326]},
  {name:'left cheek, drag left', from:[229,326], to:[194,326]},
  {name:'right cheek, drag left', from:[357,326], to:[322,326]},
  {name:'crown, drag right', from:[274,145], to:[309,145]},
];
const results = [];
for (const {name, from, to} of scenarios) {
  const model = new CharacterTouchModel(touchZones);
  assert(model.down(1,...from,rect,0));
  assert(model.move(1,...to,200));
  const frame = composeVtuberFrame(model.sample(420),420);
  const {gazeX, gazeY} = frame.dynamics.performance;
  const pose = solvePose(frame.offsets,frame.dynamics);
  const delta = (x,y) => projectBodyPoint(pose,x,y).map((n,i)=>+(n-[x,y][i]).toFixed(4));
  assert.equal(frame.phase,'drag');
  assert.deepEqual(delta(195,427),[0,0]);
  results.push({name, from, to, zone:frame.zone, pressure:frame.dynamics.pressure[frame.zone],
    gazeDesignPx:[gazeX,gazeY], dragDesignPx:[frame.offsets[frame.zone].x*570,frame.offsets[frame.zone].y*475],
    skullPointDelta:delta(285,220), wristPointDelta:delta(195,403), fingertipDelta:delta(195,427)});
}
assert.deepEqual(results[0].gazeDesignPx,results[1].gazeDesignPx);
assert.notDeepEqual(results[0].skullPointDelta,results[1].skullPointDelta);
console.log(JSON.stringify({sampleMs:420,actorCanvas:[570,475],runs:results},null,2));
