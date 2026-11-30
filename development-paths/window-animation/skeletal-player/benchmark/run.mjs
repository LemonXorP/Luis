import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {extname,resolve,sep} from 'node:path';
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {buildTrace} from './trace.mjs';
import {testUI} from './ui.mjs';

const {values}=parseArgs({options:{write:{type:'boolean'},'geometry-only':{type:'boolean'},'ui-only':{type:'boolean'}}});
if (values['ui-only'] && values['geometry-only']) throw Error('Choose one partial suite, or omit both flags for a full run.');
const root=fileURLToPath(new URL('../../',import.meta.url));
const mime={'.html':'text/html','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.js':'text/javascript'};
const baseline='be66d6703c00b345f01b16223e7655960b7d6dd4';
const joinedHair='6803e62a5d2fda966216ae17887f2ab458ecfb21';
const git=promisify(execFile);
const server=createServer(async (req,res)=>{
  try {
    let path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if (path==='/fixture') {res.writeHead(200,{'Content-Type':'text/html'});res.end('<!DOCTYPE html><title>Rig replay</title>');return;}
    if (path.endsWith('/')) path+='index.html';
    const historical=path.startsWith('/baseline/')?baseline:path.startsWith('/joined-hair/')?joinedHair:null;
    if (historical) path=path.slice(path.indexOf('/',1));
    const file=resolve(root,'.'+path);
    if (!file.startsWith(resolve(root)+sep)) throw Error('Invalid path');
    const bytes=historical ? (await git('git',['show',historical+':development-paths/window-animation'+path],{cwd:root,encoding:'buffer',maxBuffer:5*1024*1024})).stdout : await readFile(file); res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream'});res.end(bytes);
  } catch {res.writeHead(404);res.end();}
});
await new Promise((ok,error)=>{server.once('error',error);server.listen(0,'127.0.0.1',ok);});
const url='http://127.0.0.1:'+server.address().port;
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
let browser;
try {
  browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH||undefined});
  const source=new URL('../reference-skin/neutral.png',import.meta.url);
  const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
  const sourceSha256=values['ui-only']?null:sha256(await readFile(source));
  const codeSha256={};
  const production=['rig.mjs','body-rig.mjs','renderer.mjs','gpu-renderer.mjs','body-renderer.mjs','gesture.mjs','motion-response.mjs','vtuber-motion.mjs','expression.mjs','player.mjs','player.css','index.html'];
  production.push(...(await readdir(new URL('../',import.meta.url))).filter(name=>name.startsWith('hair-') && name.endsWith('.mjs')).sort());
  for (const file of [...production.map(name=>'../'+name),'./trace.mjs','../../motion-benchmark/trace.mjs','../../touch.mjs']) {
    codeSha256[file]=sha256(await readFile(new URL(file,import.meta.url)));
  }
  const manifest=JSON.parse(await readFile(new URL('../../examples/apricot/layers/manifest.json',import.meta.url)));
  const inputs=['../reference-skin/blink-skin.png','../../examples/apricot/character.json','../../examples/apricot/layers/manifest.json','../../layering/tests/evidence.json',
    ...(await readdir(new URL('../reference-skin/',import.meta.url))).filter(name=>name.startsWith('hair-') && name.endsWith('.png')).sort().map(name=>'../reference-skin/'+name),
    ...manifest.layers.map(l=>'../reference-skin/'+l.file),...Object.values(manifest.weights).map(f=>'../../examples/apricot/layers/'+f)].sort();
  const assets=createHash('sha256');
  for (const p of inputs) assets.update(p+'\0').update(await readFile(new URL(p,import.meta.url)));
  const report={skinAndInputsSha256:assets.digest('hex'),inputCount:inputs.length,schema:'luis.skeletal-touch-benchmark.v3',baseline,sourceSha256,codeSha256,browser:browser.version(),
    method:'Same 60 Hz pointer-event stream through production CharacterTouchModel at two display sampling grids (7.7 seconds), full forward-skinned triangles, 570×475 final RGBA. Independent desktop/mobile web UI checks. Controlled sampling does not measure device FPS.',
    geometryLimits:{minSignedAreaRatioExclusive:0,maxAxisRatioExclusive:3},
    pixelLimits:{fixedSillFingertipsBackgroundAndRest:0,rigidPupilAndStarMeanAbsoluteRgb:3,eachChannelNoiseOnActiveLandmark:2,minActivePixelsExclusive:8},
    checkpoints:'The three direction poses are the settled press (400 ms after contact), peak drag after a 200 ms stationary dwell, and reversed drag at release. The separate event-response probe measures first-frame behavior.',
    direction:'Mean of skinned vertices within radii 42/24/24 design px of the three pre-defined master force anchors. Press moves down/inward, then forward and reverse x excursions exceed 0.25 px.',
    runs:[],ui:[]};
  const results=[];
  if (!values['ui-only']) {
    const shapes=JSON.parse(await readFile(new URL('../../layering/tests/evidence.json',import.meta.url))).sourceAnnotations.shapes;
    for (const hz of [30,60]) {
      const page=await browser.newPage(); await page.goto(url+'/fixture');
      const result=await page.evaluate(async ({trace,shapes,events})=>{
        const {sampleRun}=await import('/skeletal-player/benchmark/sample.mjs');
        return sampleRun(trace,shapes,events);
      },{trace:buildTrace(hz),shapes,events:buildTrace(60).frames.filter(f=>f.events.length)});
      await page.close();
      results.push(result.common); report.runs.push(result.summary);
      const r=result.summary;
      console.log(hz, r.frames, 'min area',r.minTriangleAreaRatio,'max stretch',r.maxTriangleAxisRatio,
        'failed',Object.fromEntries(Object.entries(r.checks).filter(([,c])=>c.failedFrames.length).map(([id,c])=>[id,c.failedFrames.length])));
      if (r.firstInteriorLeaks.length) console.log('Interior leak examples',JSON.stringify(r.firstInteriorLeaks));
      if (!r.passed) console.log('Identity / support',r.headPatternMax,JSON.stringify(r.bodyMotion),JSON.stringify(r.extremes));
    }
    const comparisons={};
    for (const [key,base] of Object.entries({baseline:'/baseline',current:''})) {
      const page=await browser.newPage();
      await page.goto(url+'/fixture');
      comparisons[key]=await page.evaluate(async base=>{
        const {contactResponse}=await import('/skeletal-player/benchmark/response.mjs');
        return contactResponse(base);
      },base);
      await page.close();
      for (const [zone,c] of Object.entries(comparisons[key].cases)) console.log(key,zone,
        'press at event/one frame',c.press.eventFraction,c.press.first16msFraction,
        'reversal',c.reverse.eventFraction,c.reverse.first16msFraction,'checks',c.checks);
    }
    report.contactResponse=comparisons;
    report.materialSeparation={previousCommit:joinedHair};
    for (const [key,base] of [['previous','/joined-hair'],['current','']]) {
      const page=await browser.newPage();
      await page.goto(url+'/fixture');
      report.materialSeparation[key]=await page.evaluate(async base=>{
        const {materialSeparation}=await import('/skeletal-player/benchmark/materials.mjs');
        return materialSeparation(base);
      },base);
      await page.close();
      const sample=report.materialSeparation[key];
      console.log('Materials',key,sample.passed?'PASS':'FAIL',
        Object.entries(sample.checks).filter(([,pass])=>!pass).map(([id])=>id).join(' '));
      if(!sample.passed && key==='current') console.log(JSON.stringify(sample.measurements));
    }
    assert.equal(results[0].length, results[1].length);
    report.commonSampleImages={compared:results[0].length,unequalFrames:results[0].flatMap((v,i)=>v===results[1][i]?[]:[i])};
  }
  if (!values['geometry-only']) for (const mobile of [false,true]) {
    report.ui.push(await testUI(browser,url+'/skeletal-player/',mobile)); console.log('UI',mobile?'mobile':'desktop','passed');
  }
  report.passed=(!report.materialSeparation || (report.materialSeparation.current.passed && !report.materialSeparation.previous.passed)) && report.runs.every(r=>r.passed) && (!report.contactResponse || (report.contactResponse.current.passed && !report.contactResponse.baseline.passed)) && (report.commonSampleImages?.unequalFrames.length??0)===0 && report.ui.every(x=>x.passed);
  if (values.write && !values['geometry-only'] && !values['ui-only']) await writeFile(new URL('results.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
  if (!report.passed) process.exitCode=1;
} finally {await browser?.close();await new Promise(ok=>server.close(ok));}
