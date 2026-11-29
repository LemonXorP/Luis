import assert from 'node:assert/strict';
import {test} from 'node:test';
import {boundaryRuns,isPaleHairContamination} from './materials.mjs';

test('one stable cheek-to-lock edge survives isolated antialias texels',()=>{
  assert.deepEqual(boundaryRuns([true,true,true,false,true,true,false,false,false]),[true,false]);
});
test('a second dark contour or a missing side-lock border changes the measured profile',()=>{
  assert.deepEqual(boundaryRuns([true,true,false,false,true,true,false,false]),[true,false,true,false]);
  assert.deepEqual(boundaryRuns([true,true,true,true]),[true]);
});

test('skin-coloured antialias on a dark hair tip is distinguished from copper pigment and transparent padding',()=>{
  assert.equal(isPaleHairContamination([243,200,179,128],0),true);
  assert.equal(isPaleHairContamination([215,128,81,255],0),false);
  assert.equal(isPaleHairContamination([243,200,179,0],0),false);
});
