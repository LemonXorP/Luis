// Node 20+. A job plan needs only Node. Packaging verifies decodable media with ffprobe.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { validateTouchZones } from './touch.mjs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const loadJSON = async file => JSON.parse(await readFile(file,'utf8'));
const fail = message => { throw new Error(message); };
const order = ['masterImage','visibleMask','hiddenFill','rigAnchors','eventVideo','endpointVideo'];
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

async function plan(reference) {
  const models = await loadJSON(new URL('./models.json', import.meta.url));
  const routeURL='https://doyoulikelin-wq.github.io/Luis/development-paths/window-animation/route/';
  const routeFile=new URL('../../lamd/roadmap/nodes/tech-back-visual.json',import.meta.url);
  // The workbench also ships independently of the repository's roadmap directory.
  const route=await loadJSON(routeFile).catch(error=>{if (error.code==='ENOENT') return null;throw error;});
  const bytes = await readFile(reference);
  if (!bytes.length) fail('参考图为空');
  return {
    schema:'luis.window-animation.work-plan.v1',
    reference:{name:path.basename(reference),sha256:sha(bytes)},
    workflow:{url:routeURL,nodes:route?.production.steps ?? []},
    steps:order.map(id=>{
      const slot=models.slots[id];
      return {id,selectedModel:slot.model,state:slot.model?'adapter-required':'awaiting-manual-input-or-model',
        inputs:slot.requiredInputs,optionalInputs:slot.optionalInputs ?? [],outputs:slot.outputs,
        candidates:slot.candidates,manual:slot.manualFallback,acceptance:slot.acceptance};
    })
  };
}

function validateCharacter(m) {
  if (m?.schema !== 'luis.window-animation.v1' || !nonempty(m.characterId) || !nonempty(m.version)) fail('角色格式、ID 或版本无效');
  if (![m.canvas?.width,m.canvas?.height].every(n=>Number.isSafeInteger(n)&&n>0)) fail('画布尺寸无效');
  if (m.identity !== undefined || m.identitySources !== undefined) {
    const id=m.identity;
    if (!id || ![id.referenceSHA256,id.masterSHA256,id.neutralSHA256].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)) ||
        !Array.isArray(id.traits) || id.traits.length<3 || id.traits.length>5 ||
        !id.traits.every(nonempty) || new Set(id.traits).size!==id.traits.length) fail('身份记录需含三份摘要及 3–5 个可观察特征');
  }
  validateTouchZones(m.touchZones);
  const ttl = m.interruptRules?.eventTtlMs;
  if (!Array.isArray(m.motions) || !Number.isFinite(ttl) || ttl<=0 || ttl>2147483647) fail('动作或打断配置无效');
  const edges=new Set();
  for(const edge of m.motions){
    if(!nonempty(edge?.event) || !nonempty(edge.entryMotion) || !Number.isSafeInteger(edge.frames) || edge.frames<2 ||
      !Number.isFinite(edge.fps) || edge.fps<=0 || !Number.isInteger(edge.firstNovelFrame) ||
      edge.firstNovelFrame<=0 || edge.firstNovelFrame>=edge.frames) fail('动作时序无效');
    const key=JSON.stringify([edge.event,edge.entry,edge.entryMotion]);
    if(edges.has(key)) fail('动作入口重复 '+key);
    edges.add(key);
  }
}

function checkAssetName(name, extension) {
  if(typeof name!=='string' || !name.endsWith(extension) ||
    !name.split('/').every(part=>/^[a-z\d_-][a-z\d_.-]*$/i.test(part))) fail('非法资产路径 '+name);
}
async function getAsset(root, name, extension) {
  checkAssetName(name,extension);
  const file=await realpath(path.join(root,name));
  if(!file.startsWith(root+path.sep)) fail('资产越出角色目录 '+name);
  return readFile(file);
}

async function auditSourceFiles(root,m) {
  const sources=m.identitySources;
  if (!nonempty(sources?.reference) || !nonempty(sources?.master)) fail('身份溯源需要参考图与工作母版的文件路径');
  const extension=path.extname(sources.reference);
  if (!['.png','.jpg','.jpeg','.webp'].includes(extension.toLowerCase())) fail('参考图应为 PNG、JPEG 或 WebP');
  const reference=await getAsset(root,sources.reference,extension);
  const master=await getAsset(root,sources.master,'.png');
  if (sha(reference)!==m.identity.referenceSHA256) fail('参考图 SHA-256 不匹配');
  if (sha(master)!==m.identity.masterSHA256) fail('工作母版 SHA-256 不匹配');
}

async function identity(input) {
  const m=await loadJSON(input);
  validateCharacter(m);
  const root=await realpath(path.dirname(input));
  await auditSourceFiles(root,m);
  if (sha(await getAsset(root,m.portrait,'.png'))!==m.identity.neutralSHA256) fail('中性帧 SHA-256 不匹配');
  return {characterId:m.characterId,sourceFilesVerified:true,...m.identity};
}

async function review(input,runFile,...reviewFiles) {
  const {loadRun,collectVotes,summarize}=await import('./master-image/benchmark/benchmark.mjs');
  const record=await identity(input);
  const data=await loadRun(path.resolve(runFile));
  const [key,...forms]=await Promise.all(reviewFiles.map(loadJSON));
  const report=summarize(data,key ? collectVotes(data,key,forms) : new Map());
  const traits=data.cases.get(record.characterId)?.identity || [];
  const sameTraits=traits.length===record.traits.length && record.traits.every(t=>traits.includes(t));
  const matches=report.samples.filter(sample=>sample.caseId===record.characterId &&
    sample.referenceSHA256===record.referenceSHA256 && sample.image?.sha256===record.neutralSHA256);
  // Independent attempts can return identical rasters. Require consistent verdicts for that exact image.
  const passed=sameTraits && matches.length>0 && matches.every(sample=>sample.nextStage==='prepareMotionProof');
  return {characterId:record.characterId,referenceSHA256:record.referenceSHA256,neutralSHA256:record.neutralSHA256,
    runSHA256:report.runSHA256,readyForLayering:passed,
    reason:!matches.length?'noMatchingReviewedImage':!sameTraits?'identityTraitsChanged':passed?'staticReviewPassed':'staticReviewIncompleteOrFailed',
    matches:matches.map(({arm,repeat,humanRaters,byGate,nextStage})=>({arm,repeat,humanRaters,identity:byGate.identity,nextStage}))};
}

async function readLayerBundle(root, character, assets) {
  const name=character.layerBundle;
  if (name==='manifest.json') fail('分层清单与角色交付清单重名');
  const bytes=await getAsset(root,name,'.json');
  const bundle=JSON.parse(bytes);
  const directory=path.posix.dirname(name);
  const {width,height}=character.canvas;
  if (bundle.schema!=='luis.window-layers.v1' || bundle.canvas?.width!==width || bundle.canvas?.height!==height ||
      (bundle.characterId!==undefined && bundle.characterId!==character.characterId) ||
      typeof bundle.source!=='string' || path.posix.isAbsolute(bundle.source) ||
      path.posix.join(directory,bundle.source)!==character.portrait ||
      !Array.isArray(bundle.layers) || !bundle.layers.length || !Array.isArray(bundle.fills)) fail('分层来源、尺寸或清单结构无效');
  const zones=['head','left','right'];
  if (!bundle.weights || Object.keys(bundle.weights).length!==zones.length) fail('分层权重清单无效');
  const ids=new Set();
  const files=new Set();
  function png(relative) {
    checkAssetName(relative,'.png');
    files.add(path.posix.join(directory,relative));
  }
  for (const layer of bundle.layers) {
    if (!nonempty(layer?.id) || ids.has(layer.id) || (layer.driver!==undefined && !zones.includes(layer.driver))) fail('图层 ID 或驱动无效');
    ids.add(layer.id);
    png(layer.file);
  }
  for (const zone of zones) png(bundle.weights?.[zone]);
  for (const fill of bundle.fills) {
    if (!ids.has(fill?.layer)) fail('补底指向不存在的图层');
    png(fill.mask);
  }
  assets.set(name,bytes);
  return {files,sourceSHA256:bundle.sourceSHA256};
}
// ffprobe needs random access for standard MP4 files with their index at the end.
// Probe a seekable copy of the exact bytes that will be hashed and packaged.
async function probeMedia(bytes, scratchPath, name) {
  await writeFile(scratchPath, bytes);
  const result = spawnSync(process.env.FFPROBE || 'ffprobe', [
    '-v','error','-err_detect','crccheck+explode','-select_streams','v:0','-count_frames',
    '-show_entries','stream=codec_name,width,height,avg_frame_rate,nb_read_frames:format=format_name',
    '-of','json',scratchPath,
  ], {encoding:'utf8'});
  if (result.error) throw result.error;
  if (result.status!==0 || result.stderr.trim()) fail('媒体解码失败 '+name+' '+result.stderr.trim());
  const data=JSON.parse(result.stdout);
  if (!data.streams?.[0]) fail('媒体没有画面 '+name);
  return {stream:data.streams[0], formats:data.format.format_name.split(',')};
}

function checkVideo(probe, canvas, edge) {
  const {stream,formats}=probe;
  const [num,den]=stream.avg_frame_rate.split('/').map(Number);
  const rate=num/den;
  const fits=(encoded,visible)=>encoded===visible || encoded===Math.ceil(visible/2)*2;
  if(!formats.includes('mp4') || stream.codec_name!=='h264' || !fits(stream.width,canvas.width) ||
     !fits(stream.height,canvas.height) || Number(stream.nb_read_frames)!==edge.frames ||
     !Number.isFinite(rate) || Math.abs(rate-edge.fps)>0.001) fail('视频编码、尺寸、帧数或帧率不匹配 '+edge.clip);
}
async function collect(input){
  const root=await realpath(path.dirname(input));
  const m=await loadJSON(input);
  validateCharacter(m);
  if (m.identitySources!==undefined) await auditSourceFiles(root,m);
  const assets=new Map();
  const probes=new Map();
  const scratch=await mkdtemp(path.join(tmpdir(),'luis-media-probe-'));
  try {
    const pngs=new Set([m.portrait,...m.motions.flatMap(e=>[e.entry,e.exit])]);
    let sourceSHA256;
    if (m.layerBundle!==undefined) {
      const bundle=await readLayerBundle(root,m,assets);
      sourceSHA256=bundle.sourceSHA256;
      for (const name of bundle.files) pngs.add(name);
    }
    for(const name of pngs){
      const bytes=await getAsset(root,name,'.png');
      const {stream}=await probeMedia(bytes,path.join(scratch,'frame.png'),name);
      if(stream.codec_name!=='png' || Number(stream.nb_read_frames)!==1 ||
         stream.width!==m.canvas.width || stream.height!==m.canvas.height) fail('PNG 或登记尺寸无效 '+name);
      assets.set(name,bytes);
    }
    if (sourceSHA256!==undefined && sha(assets.get(m.portrait))!==sourceSHA256) fail('分层对应的母版 SHA-256 不匹配');
    if (m.identity && sha(assets.get(m.portrait))!==m.identity.neutralSHA256) fail('中性帧 SHA-256 不匹配');
    for(const edge of m.motions){
      if (!probes.has(edge.clip)) {
        const bytes=await getAsset(root,edge.clip,'.mp4');
        probes.set(edge.clip,await probeMedia(bytes,path.join(scratch,'clip.mp4'),edge.clip));
        assets.set(edge.clip,bytes);
      }
      checkVideo(probes.get(edge.clip),m.canvas,edge);
    }
  } finally {
    await rm(scratch,{recursive:true,force:true});
  }
  const checksums=Object.fromEntries([...assets].map(([name,bytes])=>[name,sha(bytes)]));
  return {manifest:m,assets,checksums};
}
async function pack(input,output){
  const {manifest,assets,checksums}=await collect(input);
  const target=path.resolve(output);
  if(await stat(target).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;})) fail('输出目录已存在 '+target);
  await mkdir(path.dirname(target),{recursive:true});
  const stage=await mkdtemp(path.join(path.dirname(target),'.luis-window-'));
  try{
    for(const [name,bytes] of assets){
      const dst=path.join(stage,name);await mkdir(path.dirname(dst),{recursive:true});await writeFile(dst,bytes);
    }
    const {identitySources,...runtime}=manifest;
    await writeFile(path.join(stage,'manifest.json'),JSON.stringify({...runtime,checksums},null,2)+'\n');
    await rename(stage,target);
    return {directory:target,assets:assets.size};
  }finally{await rm(stage,{recursive:true,force:true});}
}
async function verify(manifestFile){
  const {manifest,checksums}=await collect(manifestFile);
  if(!manifest.checksums || Object.keys(manifest.checksums).length!==Object.keys(checksums).length ||
    Object.entries(checksums).some(([name,digest])=>manifest.checksums[name]!==digest)) fail('交付包 SHA-256 校验失败');
  return {verified:true,characterId:manifest.characterId,version:manifest.version,assets:Object.keys(checksums).length};
}
const [command,...args]=process.argv.slice(2);
try {
  let result;
  if(command==='plan' && args.length===1) result=await plan(args[0]);
  else if(command==='identity' && args.length===1) result=await identity(args[0]);
  else if(command==='review' && (args.length===2 || args.length>=4)) {
    result=await review(...args);
    if (!result.readyForLayering) process.exitCode=2;
  }
  else if(command==='pack' && args.length===2) result=await pack(...args);
  else if(command==='verify' && args.length===1) result=await verify(args[0]);
  else fail('Usage: node pipeline.mjs plan REFERENCE_IMAGE | identity CHARACTER_JSON | review CHARACTER_JSON RUN_JSON [KEY_JSON REVIEW_JSON ...] | pack CHARACTER_JSON NEW_DIR | verify MANIFEST_JSON');
  console.log(JSON.stringify(result,null,2));
}catch(error){console.error(error.message);process.exitCode=1;}
