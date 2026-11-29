import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const example = fileURLToPath(new URL('./example', import.meta.url));
const cli = fileURLToPath(new URL('./pipeline.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding:'utf8' });
const readJSON = async file => JSON.parse(await readFile(file,'utf8'));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'luis-pipeline-test-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const source = join(root,'source');
  const manifest = join(source,'character.json');
  const target = join(root,'package');
  await cp(example,source,{recursive:true});
  return {source,manifest,target};
}

test('plan produces six ordered work items with manual fallbacks and no completed model outputs', async () => {
  const reference = join(example,'idle.png');
  const result = run('plan', reference);
  assert.equal(result.status,0,result.stderr);
  const plan=JSON.parse(result.stdout);
  assert.ok(plan.workflow.nodes.some(node=>node.title.includes('Live2D')));
  assert.ok(plan.workflow.nodes.every(node=>node.method && node.delivery));
  assert.equal(plan.reference.sha256,createHash('sha256').update(await readFile(reference)).digest('hex'));
  assert.deepEqual(plan.steps.map(step=>step.id),['masterImage','visibleMask','hiddenFill','rigAnchors','eventVideo','endpointVideo']);
  for (const step of plan.steps) {
    assert.equal(step.selectedModel,null);
    assert.equal(step.state,'awaiting-manual-input-or-model');
    assert.ok(step.inputs.length && step.outputs.length && step.manual && step.acceptance);
  }
});

test('real pack → verify, reject an occupied output and detect a decodable asset substitution', async t => {
  const {source,manifest,target}=await fixture(t);
  const pack=run('pack',manifest,target);
  assert.equal(pack.status,0,pack.stderr);
  assert.equal(JSON.parse(pack.stdout).assets,3);
  const file=join(target,'manifest.json');
  const verify=run('verify',file);
  assert.equal(verify.status,0,verify.stderr);
  assert.equal(JSON.parse(verify.stdout).verified,true);
  assert.match(run('pack',manifest,target).stderr,/已存在/);
  await cp(join(source,'listen.mp4'),join(target,'shake.mp4'));
  const tampered=run('verify',file);
  assert.notEqual(tampered.status,0);
  assert.match(tampered.stderr,/SHA-256/);
});

test('invalid touch ranges, runtime TTL, event type and asset references leave no package', async t => {
  const {manifest,target}=await fixture(t);
  const source=await readJSON(manifest);
  for (const change of [
    m=>{m.touchZones[1].rect=[0,0.3,0.27,0.84]},
    m=>{m.interruptRules.eventTtlMs=3_000_000_000},
    m=>{m.motions[0].event={invalidType:true}},
    m=>{m.portrait='../idle.png'},
  ]) {
    const invalid=structuredClone(source);
    change(invalid);
    await writeFile(manifest,JSON.stringify(invalid));
    assert.notEqual(run('pack',manifest,target).status,0);
    await assert.rejects(stat(target),{code:'ENOENT'});
  }
});

test('audit all authoring sources, retain identity hashes in an independent runtime package', async t => {
  const {source,manifest,target}=await fixture(t);
  const config=await readJSON(manifest);
  const bytes=await readFile(join(source,config.portrait));
  const digest=createHash('sha256').update(bytes).digest('hex');
  config.identity={referenceSHA256:digest,masterSHA256:digest,neutralSHA256:digest,traits:['curl','star','green eyes']};
  config.identitySources={reference:'reference.png',master:'master.png'};
  for (const name of Object.values(config.identitySources)) await writeFile(join(source,name),bytes);
  await writeFile(manifest,JSON.stringify(config));
  assert.equal(run('identity',manifest).status,0);
  for (const [name,err] of [['reference.png',/参考图/],['master.png',/工作母版/]]) {
    await writeFile(join(source,name),'changed source');
    assert.match(run('pack',manifest,target).stderr,err);
    await writeFile(join(source,name),bytes);
  }
  const packed=run('pack',manifest,target);
  assert.equal(packed.status,0,packed.stderr);
  await rm(source,{recursive:true});
  const file=join(target,'manifest.json');
  const delivery=await readJSON(file);
  assert.equal(delivery.identitySources,undefined);
  assert.deepEqual(delivery.identity,config.identity);
  assert.equal(run('verify',file).status,0);
  delivery.identity.neutralSHA256='1'.repeat(64);
  await writeFile(file,JSON.stringify(delivery));
  assert.match(run('verify',file).stderr,/中性帧 SHA-256/);
});

test('a PNG header without image data fails even when its registered dimensions match', async t => {
  const {source,manifest,target}=await fixture(t);
  const portrait=join(source,'idle.png');
  await writeFile(portrait,(await readFile(portrait)).subarray(0,33));
  assert.notEqual(run('pack',manifest,target).status,0);
  await assert.rejects(stat(target),{code:'ENOENT'});
});

test('a layered package includes paint, weights and fills, verifies their hashes and rejects traversal', async t => {
  const {source,manifest,target}=await fixture(t);
  const config=await readJSON(manifest);
  config.layerBundle='layers.json';
  await writeFile(manifest,JSON.stringify(config));
  const layerFile=join(source,'layers.json');
  const bundle={schema:'luis.window-layers.v1',source:'idle.png',canvas:config.canvas,
    layers:[{id:'fringe',file:'fringe.png',driver:'head'}],
    weights:{head:'weight.png',left:'weight.png',right:'weight.png'},fills:[{layer:'fringe',mask:'fill.png'}]};
  for (const file of ['fringe.png','weight.png','fill.png']) await cp(join(source,'idle.png'),join(source,file));
  await writeFile(layerFile,JSON.stringify(bundle));
  const result=run('pack',manifest,target);
  assert.equal(result.status,0,result.stderr);
  const packed=join(target,'manifest.json');
  assert.equal(run('verify',packed).status,0);
  assert.deepEqual(Object.keys((await readJSON(packed)).checksums).sort(),
    ['fill.png','fringe.png','idle.png','layers.json','listen.mp4','shake.mp4','weight.png']);
  await writeFile(join(target,'layers.json'),JSON.stringify(bundle,null,2));
  assert.match(run('verify',packed).stderr,/SHA-256/);
  bundle.fills[0].mask='../outside.png';
  await writeFile(layerFile,JSON.stringify(bundle));
  assert.match(run('pack',manifest,join(source,'bad-output')).stderr,/非法资产路径/);
  bundle.fills[0].mask='fill.png';
  bundle.sourceSHA256='0'.repeat(64);
  await writeFile(layerFile,JSON.stringify(bundle));
  assert.match(run('pack',manifest,join(source,'bad-output')).stderr,/母版 SHA-256 不匹配/);
});

test('a valid MP4 with its frame index after the video data can be packaged', async t => {
  const ffmpeg=process.env.FFMPEG || 'ffmpeg';
  if (spawnSync(ffmpeg,['-version']).error?.code==='ENOENT') return t.skip('ffmpeg needed to remux this fixture');
  const {source,manifest,target}=await fixture(t);
  const normal=join(source,'metadata-last.mp4');
  const remux=spawnSync(ffmpeg,['-v','error','-i',join(source,'shake.mp4'),'-c','copy',normal],{encoding:'utf8'});
  assert.equal(remux.status,0,remux.stderr);
  const bytes=await readFile(normal);
  assert.ok(bytes.indexOf('moov')>bytes.indexOf('mdat'));
  const config=await readJSON(manifest);
  config.motions[0].clip='metadata-last.mp4';
  await writeFile(manifest,JSON.stringify(config));
  const result=run('pack',manifest,target);
  assert.equal(result.status,0,result.stderr);
});
