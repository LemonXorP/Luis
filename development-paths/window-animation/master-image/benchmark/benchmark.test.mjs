import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {copyFile, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {blindPack, collectVotes, gates, loadRun, summarize} from './benchmark.mjs';

async function fixture(t) {
  const dir=await mkdtemp(path.join(os.tmpdir(),'luis-master-bench-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  await copyFile(new URL('../pose-guide.png',import.meta.url),path.join(dir,'guide.png'));
  await writeFile(path.join(dir,'a.txt'),'Prompt A');
  await writeFile(path.join(dir,'b.txt'),'Prompt B');
  const receipt=async name=>({path:name,sha256:createHash('sha256').update(await readFile(path.join(dir,name))).digest('hex')});
  const png=await receipt('guide.png');
  const run={schema:'window-master-bench/v1',protocol:'test',guide:png,generator:{name:'fixture'},repeats:2,
    cases:[{id:'fictional',identity:['eyes','clip','marks'],reference:png,prompts:{A:await receipt('a.txt'),B:await receipt('b.txt')}}],
    attempts:[{caseId:'fictional',arm:'A',repeat:1,state:'generated',image:png,raw:png},
      {caseId:'fictional',arm:'B',repeat:1,state:'failed',reason:'no output'}]};
  const file=path.join(dir,'run.json');
  async function load() { await writeFile(file,JSON.stringify(run));return loadRun(file); }
  return {dir,run,load};
}

function rating(key, name, value='pass') {
  const ratings=Object.fromEntries(Object.keys(gates).map(k=>[k,value]));
  return {schema:'window-master-review/v1',packID:key.packID,reviewer:{kind:'human',id:name,device:'test'},
    entries:Object.keys(key.entries).map(id=>({id,ratings:{...ratings},note:'fictional test observation'}))};
}
function mockKey(data) {
  return {schema:'window-master-key/v1',packID:'fixture',runSHA256:data.digest,
    entries:{'C-0123456789':JSON.stringify(['fictional','A',1])}};
}

test('all generation slots stay in the denominator; unrated is not a pass or a fail',async t=>{
  const f=await fixture(t), report=summarize(await f.load());
  assert.equal(report.totals.A.planned,2);
  assert.equal(report.totals.A.generated,1);
  assert.equal(report.totals.A.pendingGeneration,1);
  assert.equal(report.totals.A.awaitingReview,1);
  assert.deepEqual(report.totals.A.confirmedPassPerReviewed,[0,0]);
  assert.equal(report.totals.B.generationFailed,1);
  assert.equal(report.pairs.unresolved,2);
  assert.ok(report.samples[0].raw.width>0 && report.samples[0].image.height>0);
});

test('reject swapped assets, out-of-plan or repeated slots, corrupt image data and identical arms',async t=>{
  const f=await fixture(t);
  const original=structuredClone(f.run.attempts);
  f.run.attempts.push(original[0]);
  await assert.rejects(f.load(),/重复/);
  f.run.attempts=original;f.run.attempts[0].repeat=3;
  await assert.rejects(f.load(),/计划/);
  f.run.attempts[0].repeat=1;
  const p=f.run.cases[0].prompts;const b=p.B;p.B=p.A;
  await assert.rejects(f.load(),/完全相同/);p.B=b;
  await writeFile(path.join(f.dir,'b.txt'),'unexpected edited prompt');
  await assert.rejects(f.load(),/SHA-256/);
  await writeFile(path.join(f.dir,'b.txt'),'Prompt B');
  const fake=Buffer.from('not a raster');await writeFile(path.join(f.dir,'bad.png'),fake);
  f.run.attempts[0].image={path:'bad.png',sha256:createHash('sha256').update(fake).digest('hex')};
  await assert.rejects(f.load());
});

test('blinded packet exports anonymous redistributable materials and a separate private key',async t=>{
  const f=await fixture(t), data=await f.load();
  const target=path.join(f.dir,'output');
  const result=await blindPack(data,target);
  const key=JSON.parse(await readFile(result.operatorKey,'utf8'));
  const [name]=Object.keys(key.entries);
  assert.equal(key.entries[name],JSON.stringify(['fictional','A',1]));
  const files=await readdir(result.distribution);
  assert.ok(files.includes('index.html')&& files.includes(name+'.png') && files.includes(name+'-raw.png'));
  assert.ok(!files.includes('key.json'));
  const html=await readFile(path.join(result.distribution,'index.html'),'utf8');
  assert.ok(!html.includes('a.txt') && !html.includes('fictional') && !html.includes('Prompt A'));
  assert.ok(html.includes('width:114px;height:95px') && html.includes(key.packID));
  await assert.rejects(blindPack(data,target),/已存在/);
});

test('at least three distinct active raters; ties and blank votes stay unresolved',async t=>{
  const f=await fixture(t), data=await f.load(), key=mockKey(data);
  const [one,two,three]=['ONE','two','three'].map(s=>rating(key,s));
  const tally=r=>summarize(data,collectVotes(data,key,r)).samples[0];
  assert.equal(tally([one,two]).verdict,'awaitingReview');
  assert.equal(tally([one,two]).nextStage,'reviewIdentity');
  assert.equal(tally([one,two,rating(key,'blank','unrated')]).humanRaters,2);
  assert.throws(()=>tally([one,rating(key,' one ')]),/重复/);
  three.entries[0].ratings.identity='fail';
  assert.equal(tally([one,two,three]).verdict,'staticPass');
  assert.equal(tally([one,two,three]).nextStage,'prepareMotionProof');
  two.entries[0].ratings.identity='unrated';
  assert.equal(tally([one,two,three]).verdict,'awaitingReview');
  assert.deepEqual(tally([one,two,three]).byGate.identity,{pass:1,fail:1,unrated:1,decision:'unrated'});
  two.entries[0].ratings.identity='fail';
  assert.equal(tally([one,two,three]).verdict,'staticFail');
  assert.equal(tally([one,two,three]).nextStage,'correctIdentity');
  for (const form of [one,two,three]) {
    form.entries[0].ratings.identity='pass';
    form.entries[0].ratings.handContact='unrated';
  }
  assert.equal(tally([one,two,three]).nextStage,'reviewComposition');
  one.entries[0].ratings.handContact=two.entries[0].ratings.handContact='fail';
  assert.equal(tally([one,two,three]).nextStage,'correctComposition');
});

test('reject a form for a different pack, replayed candidate, unknown gate and stale key',async t=>{
  const f=await fixture(t),data=await f.load(),key=mockKey(data);
  const form=rating(key,'r');
  assert.throws(()=>collectVotes(data,{...key,runSHA256:'stale'},[form]),/不匹配/);
  assert.throws(()=>collectVotes(data,key,[{...form,packID:'other'}]),/不匹配/);
  assert.throws(()=>collectVotes(data,key,[{...form,entries:[...form.entries,...form.entries]}]),/重复/);
  form.entries[0].ratings.unknown='pass';
  assert.throws(()=>collectVotes(data,key,[form]),/门槛/);
});

test('only the exact registered character, traits and delivered neutral can inherit a passing blind review',async t=>{
  const f=await fixture(t), data=await f.load(), key=mockKey(data);
  const config=JSON.parse(await readFile(new URL('../../example/character.json',import.meta.url),'utf8'));
  const digest=data.guide.sha256;
  Object.assign(config,{characterId:'fictional',portrait:'guide.png',identitySources:{reference:'guide.png',master:'guide.png'},
    identity:{referenceSHA256:digest,masterSHA256:digest,neutralSHA256:digest,traits:['eyes','clip','marks']}});
  const file=path.join(f.dir,'character.json');
  await writeFile(file,JSON.stringify(config));
  const audit=(...files)=>spawnSync(process.execPath,[fileURLToPath(new URL('../../pipeline.mjs',import.meta.url)),
    'review',file,path.join(f.dir,'run.json'),...files],{encoding:'utf8'});
  assert.equal(audit().status,2);
  const receipts=[key,...['a','b','c'].map(r=>rating(key,r))];
  const files=[];
  for (const [index,receipt] of receipts.entries()) {
    const dest=path.join(f.dir,index+'.json');files.push(dest);await writeFile(dest,JSON.stringify(receipt));
  }
  const passed=audit(...files);
  assert.equal(passed.status,0,passed.stderr);
  assert.equal(JSON.parse(passed.stdout).readyForLayering,true);
  config.identity.traits[0]='different eyes';
  await writeFile(file,JSON.stringify(config));
  assert.equal(JSON.parse(audit(...files).stdout).reason,'identityTraitsChanged');
  config.characterId='other-character';
  await writeFile(file,JSON.stringify(config));
  assert.equal(JSON.parse(audit(...files).stdout).reason,'noMatchingReviewedImage');
});
