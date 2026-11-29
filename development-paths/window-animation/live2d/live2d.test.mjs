import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import {bindCubismTouch} from './touch-adapter.mjs';
import {inspectPackage} from './preflight.mjs';
import {probeCubismRig} from './probe.mjs';
import {WindowTouchModel} from '../touch.mjs';

const binding = JSON.parse(await readFile(new URL('./apricot.binding.json',import.meta.url)));
const layers = JSON.parse(await readFile(new URL('../examples/apricot/layers/manifest.json',import.meta.url)));
const character = JSON.parse(await readFile(new URL('../examples/apricot/character.json',import.meta.url)));
const zero = () => ({head:{x:0,y:0},left:{x:0,y:0},right:{x:0,y:0}});
function frameworkFixture() {
  const ids = Object.values(binding.channels).map(c=>c.id);
  const layerIds = Object.keys(binding.drawableOwners);
  const values = ids.map(()=>0);
  const vertices = layerIds.map(()=>new Float32Array([0,0,1,0,0,1]));
  return {
    ids,values,vertices,
    getParameterCount:()=>ids.length,
    getParameterId:i=>({getString:()=>({s:ids[i]})}),
    getParameterDefaultValue:()=>0,getParameterMinimumValue:()=>-1,getParameterMaximumValue:()=>1,
    setParameterValueByIndex:(i,v)=>{ values[i]=v; },
    getCanvasWidth:()=>570,getDrawableCount:()=>layerIds.length,
    getDrawableVertexPositions:i=>vertices[i],
    getDrawableId:i=>({getString:()=>layerIds[i]}),
    getDrawableVertexIndices:()=>new Uint16Array([0,1,2]),
    update() {
      for (const [i,id] of layerIds.entries()) {
        const zone = ['head','left','right'].indexOf(binding.drawableOwners[id]);
        const x = zone<0 ? 0 : values[2*zone] * .25, y = zone<0 ? 0 : values[2*zone+1] * .25;
        vertices[i].set([x,y,1+x,y,x,1+y]);
      }
    }
  };
}
test('binding names the exact source neutral and independent owners for every plate', () => {
  assert.equal(binding.sourceSHA256,layers.sourceSHA256);
  assert.deepEqual(Object.entries(binding.drawableOwners),layers.layers.map(row=>[row.id,row.driver ?? 'fixed']));
});
test('real gesture state machine drives a one-sided hold, limits, release and reset', () => {
  const model = frameworkFixture(), drive = bindCubismTouch(model,binding.channels);
  const touch = new WindowTouchModel(character.touchZones);
  const zone = character.touchZones.find(z=>z.id==='left');
  const rect = {width:570,height:475,top:0,left:0};
  const [l,t,r,b]=zone.rect;
  touch.down(1,(l+r)*285,(t+b)*237.5,rect,0);
  const held = drive(touch.sample(600).offsets);
  assert.equal(held[2],10/26); assert.equal(held[0]+held[1]+held[4]+held[5],0);
  touch.move(1,-9999,9999); assert.deepEqual(drive(touch.sample(650).offsets),[0,0,-1,1,0,0]);
  touch.up(1,651); assert.deepEqual(drive(touch.sample(1080).offsets),[0,0,0,0,0,0]);
});
test('rejects missing, repeated or miscalibrated physical parameters before writing', () => {
  const model = frameworkFixture(); model.ids.pop();
  assert.throws(()=>bindCubismTouch(model,binding.channels),/缺少物理/);
  assert.deepEqual(model.values,[0,0,0,0,0,0]);
  const duplicate = structuredClone(binding.channels);
  duplicate['head.y'].id=duplicate['head.x'].id;
  assert.throws(()=>bindCubismTouch(frameworkFixture(),duplicate),/独立/);
  const invalid = frameworkFixture(); invalid.getParameterDefaultValue=()=>.1;
  assert.throws(()=>bindCubismTouch(invalid,binding.channels),/静息/);
});
test('invalid sample does not partially write and excursions saturate at legal extrema', () => {
  const model=frameworkFixture(), drive=bindCubismTouch(model,binding.channels);
  const invalid=zero(); invalid.left.x=1; invalid.right.y=NaN;
  assert.throws(()=>drive(invalid),/有效/); assert.deepEqual(model.values,[0,0,0,0,0,0]);
  const pose=zero(); pose.right.x=-50; pose.right.y=100;
  assert.deepEqual(drive(pose),[0,0,0,0,-1,1]);
});
test('24 mesh samples pass on independent synthetic parts and restore neutral', () => {
  const model=frameworkFixture(), report=probeCubismRig(model,binding);
  assert.equal(report.poses.length,24); assert.equal(report.pass,true);
  assert.deepEqual(model.values,[0,0,0,0,0,0]);
});
test('mesh sweep catches fixed finger movement, inversion and ineffective rig', () => {
  for (const mode of ['fixed','flip','static']) {
    const model=frameworkFixture(), update=model.update.bind(model);
    model.update=()=>{
      if (mode==='static') return;
      update();
      if (model.values[0] !== 0) {
        if (mode==='fixed') model.vertices.at(-1)[0] += 1;
        else model.vertices[Object.keys(binding.drawableOwners).indexOf('frontHair')][2] -= 2;
      }
    };
    assert.equal(probeCubismRig(model,binding).pass,false,mode);
  }
});
test('area-preserving shear fails the triangle singular-value ratio gate', () => {
  const model = frameworkFixture(), update=model.update.bind(model);
  model.update=()=>{
    update();
    if (model.values[0]) model.vertices[Object.keys(binding.drawableOwners).indexOf('frontHair')][4] += 3;
  };
  const report=probeCubismRig(model,binding);
  const shear=report.poses.find(p=>p.zone==='head' && p.x!==0 && p.y===0);
  assert.equal(shear.minAreaRatio,1); assert.equal(shear.maxAreaRatio,1);
  assert.ok(shear.maxAnisotropy>3); assert.equal(shear.pass,false);
});
const bytes = value => new TextEncoder().encode(JSON.stringify(value));
function packageFixture() {
  const moc = new Uint8Array(128); moc.set([77,79,67,51]);
  const img = new Uint8Array(33); img.set([137,80,78,71,13,10,26,10]); img.set([73,72,68,82],12);
  const cfg={Version:3,FileReferences:{Moc:'character.moc3',Textures:['tex/0.png'],Motions:{idle:[{File:'idle.json',Sound:'tap.wav'}]}}};
  const files = new Map([['config.model3.json',bytes(cfg)],['character.moc3',moc],['tex/0.png',img],
    ['idle.json',bytes({})],['tap.wav',new Uint8Array([1])]]);
  return {cfg,files,read:async path=>{if(!files.has(path)) throw Error('missing: '+path); return files.get(path);}};
}
test('preflight checks referenced files and computes reproducible SHA256', async () => {
  const {read}=packageFixture(), report=await inspectPackage('config.model3.json',read);
  assert.equal(report.files.length,5); assert.match(report.files[0].sha256,/^[0-9a-f]{64}$/);
});
test('preflight rejects an invalid moc, missing nested sound and escaping texture', async () => {
  const {files,read,cfg}=packageFixture(); files.delete('tap.wav');
  await assert.rejects(inspectPackage('config.model3.json',read),/missing.*tap/);
  files.set('character.moc3',new Uint8Array([1]));
  await assert.rejects(inspectPackage('config.model3.json',read),/MOC3/);
  cfg.FileReferences.Moc='../outside'; files.set('config.model3.json',bytes(cfg));
  await assert.rejects(inspectPackage('config.model3.json',read),/超出/);
});
