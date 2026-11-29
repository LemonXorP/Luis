import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {extname,resolve,sep} from 'node:path';
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {buildTrace} from '../../motion-benchmark/trace.mjs';
import {testUI} from './ui.mjs';

const {values}=parseArgs({options:{write:{type:'boolean'},'geometry-only':{type:'boolean'},'ui-only':{type:'boolean'}}});
if (values['ui-only'] && values['geometry-only']) throw Error('Choose one partial suite, or omit both flags for a full run.');
const root=fileURLToPath(new URL('../../',import.meta.url));
const mime={'.html':'text/html','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.js':'text/javascript'};
const server=createServer(async (req,res)=>{
  try {
    let path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if (path==='/fixture') {res.writeHead(200,{'Content-Type':'text/html'});res.end('<!DOCTYPE html><title>Rig replay</title>');return;}
    if (path.endsWith('/')) path+='index.html';
    const file=resolve(root,'.'+path);
    if (!file.startsWith(resolve(root)+sep)) throw Error('Invalid path');
    const bytes=await readFile(file); res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream'});res.end(bytes);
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
  for (const file of ['../rig.mjs','../renderer.mjs','../gesture.mjs','../player.mjs','../../motion-benchmark/trace.mjs','../../touch.mjs']) {
    codeSha256[file]=sha256(await readFile(new URL(file,import.meta.url)));
  }
  const report={schema:'luis.skeletal-touch-benchmark.v1',sourceSha256,codeSha256,browser:browser.version(),
    method:'Same 7.7 s WindowTouchModel trajectory at 30 and 60 Hz, full forward-skinned triangles, 570×475 final RGBA. Independent desktop/mobile web UI checks. Controlled sampling does not measure device FPS.',
    geometryLimits:{minSignedAreaRatioExclusive:0,maxAxisRatioExclusive:3},
    pixelLimits:{fixedLandmarksAndRest:0,eachChannelNoiseOnActiveLandmark:2,minActivePixelsExclusive:8},
    direction:'Mean of skinned vertices within radii 42/24/24 design px of the three pre-defined master force anchors. Press moves down/inward, then forward and reverse x excursions exceed 0.25 px.',
    runs:[],ui:[]};
  const results=[];
  if (!values['ui-only']) {
    const shapes=JSON.parse(await readFile(new URL('../../layering/tests/evidence.json',import.meta.url))).sourceAnnotations.shapes;
    for (const hz of [30,60]) {
      const page=await browser.newPage(); await page.goto(url+'/fixture');
      const result=await page.evaluate(async ({trace,shapes})=>{
        const {sampleRun}=await import('/skeletal-player/benchmark/sample.mjs');
        return sampleRun(trace,shapes);
      },{trace:buildTrace(hz),shapes});
      await page.close();
      results.push(result.common); report.runs.push(result.summary);
      const r=result.summary;
      console.log(hz, r.frames, r.minTriangleAreaRatio,r.maxTriangleAxisRatio,JSON.stringify(Object.entries(r.checks).filter(([,c])=>c.failedFrames.length)),r.directions);
    }
    assert.equal(results[0].length, results[1].length);
    report.commonSampleImages={compared:results[0].length,unequalFrames:results[0].flatMap((v,i)=>v===results[1][i]?[]:[i])};
  }
  if (!values['geometry-only']) for (const mobile of [false,true]) {
    report.ui.push(await testUI(browser,url+'/skeletal-player/',mobile)); console.log('UI',mobile?'mobile':'desktop','passed');
  }
  report.passed=report.runs.every(r=>r.passed) && (report.commonSampleImages?.unequalFrames.length??0)===0 && report.ui.every(x=>x.passed);
  if (values.write && !values['geometry-only'] && !values['ui-only']) await writeFile(new URL('results.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
  if (!report.passed) process.exitCode=1;
} finally {await browser?.close();await new Promise(ok=>server.close(ok));}
