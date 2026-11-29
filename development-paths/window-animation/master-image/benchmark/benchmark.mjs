// Node 20+; ffprobe verifies the input rasters; ffmpeg strips metadata on blind export.
import {createHash, randomBytes, randomInt} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const arms = ['A', 'B'];
export const gates = {
  identity: '身份特征、位置与左右',
  handContact: '左右指组各自扣住同一窗沿',
  framing: '视角、画幅与窗线',
  headAccess: '发顶的可触区域',
  leftCheekAccess: '观看者左软颊的可触区域',
  rightCheekAccess: '观看者右软颊的可触区域',
  thumbnail: '114 × 95 识别角色与双手接触'
};
const options = ['pass', 'fail', 'unrated'];
const hash = data => createHash('sha256').update(data).digest('hex');
const attemptID = (c, a, r) => JSON.stringify([c, a, r]);
const ok = (condition, msg) => { if (!condition) throw Error(msg); };
const nonempty = v => typeof v === 'string' && v.trim().length > 0;
const readJSON = async file => JSON.parse(await readFile(file, 'utf8'));

function runTool(name, args) {
  const result = spawnSync(name, args, {encoding:'utf8'});
  if (result.error) throw result.error;
  ok(result.status === 0 && !result.stderr.trim(), name + ': ' + result.stderr.trim());
  return result.stdout;
}

async function asset(base, spec, image) {
  ok(nonempty(spec?.path) && /^[a-f0-9]{64}$/.test(spec.sha256), '资产缺少相对路径或 SHA-256');
  ok(!path.isAbsolute(spec.path), '工单资产路径必须相对于 RUN 文件');
  const file = path.resolve(base, spec.path);
  const bytes = await readFile(file);
  ok(hash(bytes) === spec.sha256, '资产 SHA-256 已改变 ' + spec.path);
  const info = {file, sha256:spec.sha256};
  if (!image) {
    ok(nonempty(bytes.toString('utf8')), '空提示词 ' + spec.path);
    return info;
  }
  const output = runTool(process.env.FFPROBE || 'ffprobe', ['-v','error','-err_detect','crccheck+explode',
    '-select_streams','v:0','-count_frames','-show_entries','stream=width,height,codec_name,nb_read_frames','-of','json',file]);
  const stream = JSON.parse(output).streams?.[0];
  ok(stream && ['png','mjpeg','webp'].includes(stream.codec_name) && Number(stream.nb_read_frames) === 1 &&
     stream.width > 0 && stream.height > 0, '需要可解码的单帧 PNG/JPEG/WebP ' + spec.path);
  return {...info, width:stream.width, height:stream.height};
}

export async function loadRun(filename) {
  const bytes = await readFile(filename);
  const run = JSON.parse(bytes), base = path.dirname(filename);
  ok(run.schema === 'window-master-bench/v1' && nonempty(run.protocol), '缺少基准协议');
  ok(nonempty(run.generator?.name) && Number.isSafeInteger(run.repeats) && run.repeats > 0, '生成器或重复数无效');
  ok(Array.isArray(run.cases) && run.cases.length && Array.isArray(run.attempts), '样本集或生成记录缺失');
  const guide = await asset(base, run.guide, true);
  const cases = new Map(), attempts = new Map();
  for (const c of run.cases) {
    ok(nonempty(c?.id) && !cases.has(c.id), '角色 ID 缺失或重复');
    ok(Array.isArray(c.identity) && c.identity.length >= 3 && c.identity.length <= 5 &&
      c.identity.every(nonempty) && new Set(c.identity).size === c.identity.length, c.id + ' 需列出 3–5 个可见身份特征');
    const reference = await asset(base, c.reference, true);
    const prompts = {};
    for (const arm of arms) prompts[arm] = await asset(base, c.prompts?.[arm], false);
    ok(prompts.A.sha256 !== prompts.B.sha256, 'A/B 提示词字节完全相同 ' + c.id);
    cases.set(c.id,{...c, reference,prompts});
  }
  for (const t of run.attempts) {
    const id = attemptID(t.caseId,t.arm,t.repeat);
    ok(cases.has(t.caseId) && arms.includes(t.arm) && Number.isSafeInteger(t.repeat) && t.repeat >= 1 &&
      t.repeat <= run.repeats && !attempts.has(id), '尝试不属计划或重复 ' + id);
    if (t.state === 'generated') {
      const image = await asset(base,t.image,true);
      const raw = t.raw ? await asset(base,t.raw,true) : null;
      attempts.set(id,{...t,image,raw});
    } else {
      ok(t.state === 'failed' && nonempty(t.reason) && !t.image, '生成失败缺少原因或状态无效 ' + id);
      attempts.set(id,t);
    }
  }
  return {run, guide, cases, attempts, digest:hash(bytes)};
}

function shuffled(list) {
  const values = [...list];
  for (let i = values.length-1; i > 0; i--) {
    const j = randomInt(i+1);
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

function blindPNG(source, dest) {
  runTool(process.env.FFMPEG || 'ffmpeg',['-v','error','-i',source,'-frames:v','1','-map_metadata','-1',
    '-c:v','png','-f','image2',dest]);
}

export async function blindPack(data, destination) {
  const target = path.resolve(destination);
  ok(!(await stat(target).then(()=>true, e=>{if(e.code==='ENOENT')return false;throw e;})), '盲审输出目录已存在');
  const candidates = shuffled([...data.attempts].filter(([,t])=>t.state==='generated'));
  ok(candidates.length, '没有可盲审的出图');
  const stage = await mkdtemp(path.join(path.dirname(target),'.blind-'));
  try {
    const reviewDir = path.join(stage,'review');
    await mkdir(reviewDir);
    const entries = {}, items = [], refs = new Map(), packID = randomBytes(12).toString('hex');
    for (const [attempt, t] of candidates) {
      const c = data.cases.get(t.caseId);
      if (!refs.has(t.caseId)) {
        const name = 'ref-' + randomBytes(6).toString('hex') + '.png';
        blindPNG(c.reference.file,path.join(reviewDir,name)); refs.set(t.caseId,name);
      }
      const id = 'C-' + randomBytes(5).toString('hex');
      entries[id] = attempt;
      blindPNG(t.image.file,path.join(reviewDir,id+'.png'));
      if (t.raw) blindPNG(t.raw.file,path.join(reviewDir,id+'-raw.png'));
      items.push({id,reference:refs.get(t.caseId),identity:c.identity,raw:Boolean(t.raw)});
    }
    const key = {schema:'window-master-key/v1',runSHA256:data.digest,packID,entries};
    await writeFile(path.join(stage,'key.json'),JSON.stringify(key,null,2)+'\n');
    const template = await readFile(new URL('./blind-template.html',import.meta.url),'utf8');
    const payload = JSON.stringify({packID,items,gates}).replaceAll('<','\\u003c');
    await writeFile(path.join(reviewDir,'index.html'),template.replace('__BENCH_DATA__',()=>payload));
    await rename(stage,target);
    return {anonymousCandidates:items.length,distribution:path.join(target,'review'),operatorKey:path.join(target,'key.json')};
  } finally { await rm(stage,{recursive:true,force:true}); }
}

export function collectVotes(data,key,forms) {
  const generated = new Set([...data.attempts].filter(([,t])=>t.state==='generated').map(([id])=>id));
  ok(key?.schema==='window-master-key/v1' && key.runSHA256===data.digest && nonempty(key.packID), '盲审键与运行清单不匹配');
  const entries = Object.entries(key.entries);
  ok(entries.length===generated.size && new Set(entries.map(([,a])=>a)).size===generated.size &&
    entries.every(([id,a])=>/^C-[0-9a-f]{10}$/.test(id) && generated.has(a)), '盲审键映射不完整或重复');
  const seen = new Set(), votes = new Map();
  for (const f of forms) {
    ok(f?.schema==='window-master-review/v1' && f.packID===key.packID &&
       f.reviewer?.kind==='human' && nonempty(f.reviewer.id) && Array.isArray(f.entries),'盲评表来源或评委不匹配');
    const rater = f.reviewer.id.trim().toLowerCase();
    ok(!seen.has(rater),'评委 ID 重复 '+rater); seen.add(rater);
    const candidates = new Set();
    for (const e of f.entries) {
      ok(Object.hasOwn(key.entries,e.id) && !candidates.has(e.id),'盲评表出现其他候选或重复候选');
      candidates.add(e.id);
      ok(Object.keys(gates).every(g=>options.includes(e.ratings?.[g])) &&
        Object.keys(e.ratings).length===Object.keys(gates).length, '门槛评级需完整填写，未测用 unrated');
      ok(!Object.values(e.ratings).includes('fail') || nonempty(e.note),'失败需保留位置或可观察现象');
      const attempt = key.entries[e.id];
      if (!votes.has(attempt)) votes.set(attempt,[]);
      votes.get(attempt).push({rater,ratings:e.ratings,note:e.note||'',
        thumbnailObservation:e.thumbnailObservation||'',device:f.reviewer.device||''});
    }
  }
  return votes;
}

function grade(ballots=[]) {
  const participating = ballots.filter(b=>Object.values(b.ratings).some(v=>v!=='unrated'));
  const byGate = {};
  for (const g of Object.keys(gates)) {
    const score = {pass:0,fail:0,unrated:0};
    for (const b of ballots) score[b.ratings[g]]++;
    let decision='unrated';
    if (participating.length >= 3) {
      if (score.pass >= 2 && score.pass > score.fail) decision='pass';
      if (score.fail >= 2 && score.fail > score.pass) decision='fail';
    }
    byGate[g]={...score,decision};
  }
  const decisions = Object.values(byGate).map(x=>x.decision);
  const verdict = decisions.includes('fail') ? 'staticFail' : decisions.every(x=>x==='pass') ? 'staticPass' : 'awaitingReview';
  let nextStage='reviewIdentity';
  if (byGate.identity.decision==='fail') nextStage='correctIdentity';
  if (byGate.identity.decision==='pass') {
    if (verdict==='staticPass') nextStage='prepareMotionProof';
    else nextStage=verdict==='staticFail'?'correctComposition':'reviewComposition';
  }
  return {verdict,nextStage,humanRaters:participating.length,byGate,ballots};
}

export function summarize(data, votes=new Map()) {
  const {run, attempts, cases} = data;
  const samples = [], totals = {};
  for (const arm of arms) totals[arm]={planned:run.repeats*cases.size, generated:0, generationFailed:0, pendingGeneration:0,
    staticPass:0,staticFail:0,awaitingReview:0};
  const pairs = {bothPass:0,onlyA:0,onlyB:0,neitherPass:0,unresolved:0};
  for (const c of cases.values()) {
    for(let repeat=1;repeat<=run.repeats;repeat++) {
      const states=[];
      for(const arm of arms) {
        const id=attemptID(c.id,arm,repeat), t=attempts.get(id), count=totals[arm];
        const sample={caseId:c.id,arm,repeat,promptSHA256:c.prompts[arm].sha256,referenceSHA256:c.reference.sha256};
        if(t?.state==='generated') {
          count.generated++;
          Object.assign(sample,grade(votes.get(id)));
          count[sample.verdict]++;
          sample.image={sha256:t.image.sha256,width:t.image.width,height:t.image.height};
          if (t.raw) sample.raw={sha256:t.raw.sha256,width:t.raw.width,height:t.raw.height};
        } else {
          sample.verdict=t?'generationFailed':'pendingGeneration'; count[sample.verdict]++;
          if (t) sample.reason=t.reason;
        }
        samples.push(sample);states.push(sample.verdict);
      }
      if(states.some(s=>s==='pendingGeneration'||s==='awaitingReview')) pairs.unresolved++;
      else if(states.every(s=>s==='staticPass')) pairs.bothPass++;
      else if(states[0]==='staticPass') pairs.onlyA++;
      else if(states[1]==='staticPass') pairs.onlyB++;
      else pairs.neitherPass++;
    }
  }
  for (const v of Object.values(totals)) {
    v.reviewed = v.staticPass+v.staticFail;
    v.confirmedPassPerPlanned = [v.staticPass,v.planned];
    v.confirmedPassPerReviewed = [v.staticPass,v.reviewed];
  }
  return {schema:'window-master-report/v1',protocol:run.protocol,runSHA256:data.digest,
    guideSHA256:data.guide.sha256,generator:run.generator,totals,pairs,samples,
    motion:'not measured by this still-image benchmark',promptSelection:'requires separate preregistered release decision'};
}

async function main() {
  const [command,filename,...args] = process.argv.slice(2);
  ok(filename && (command==='blind'&&args.length===1 || command==='check'&&(args.length===0||args.length>=2)),
    'node benchmark.mjs check RUN.json [KEY.json REVIEW.json ...] | blind RUN.json NEW_DIR');
  const data = await loadRun(path.resolve(filename));
  if(command==='blind') return blindPack(data,args[0]);
  if(!args.length) return summarize(data);
  const [key,...forms]=await Promise.all(args.map(readJSON));
  return summarize(data,collectVotes(data,key,forms));
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  try { console.log(JSON.stringify(await main(),null,2)); }
  catch (e) { console.error(e.message);process.exitCode=1; }
}
