// Replay real input targets through the production gesture controller and Canvas renderer.
// Usage: node capture.mjs --out /tmp/luis-temporal-captures
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile, rename} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve, join, extname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options:{out:{type:'string'}}});
if (!values.out) throw Error('Supply --out CACHE_DIRECTORY to store lossless frames outside the repository');
const out = resolve(values.out);
const root = fileURLToPath(new URL('../../../',import.meta.url));
const fps = 60;
const endMs = 2500;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// The points below are 240 × 200 CSS coordinates and milliseconds. They are separate
// authored takes, including separate origins, turnaround times, lengths and event types.
const clips = [
  {id:'cal-head-arc',split:'calibration',description:'wide diagonal pet, reversal, long hold',actions:[
    {zone:'head',knots:[[200,120,52],[450,120,52],[850,152,62],[1070,146,71],[1420,100,45],[1850,100,45]],end:1920}]},
  {id:'cal-left-press',split:'calibration',description:'left cheek hold, upward push, near-stationary release',actions:[
    {zone:'left',knots:[[250,91,137],[550,91,137],[950,118,120],[1210,101,136],[1650,76,145],[1800,76,145]],end:1830}]},
  {id:'cal-right-handoff',split:'calibration',description:'right cheek then left before first release has settled',actions:[
    {zone:'right',knots:[[180,149,138],[400,149,138],[680,124,127],[730,124,127]],end:750},
    {zone:'left',knots:[[820,94,136],[1010,94,136],[1310,121,145],[1640,78,134]],end:1730}]},
  {id:'hold-right-zig',split:'holdout',description:'right edge, faster right-left reversal and cancellation',actions:[
    {zone:'right',knots:[[280,208,123],[485,208,123],[730,174,136],[880,217,115],[1260,181,130],[1630,181,130]],end:1680,cancel:true}]},
  {id:'hold-head-left',split:'holdout',description:'off-centre crown pet then direct left cheek while hair is returning',actions:[
    {zone:'head',knots:[[120,106,38],[375,106,38],[610,78,48],[840,131,56]],end:900},
    {zone:'left',knots:[[960,90,139],[1120,90,139],[1400,121,127],[1610,104,146],[1850,82,128]],end:1940}]},
  {id:'hold-left-right-taps',split:'holdout',description:'brief stationary left tap, then right cheek with vertical drag and reverse',actions:[
    {zone:'left',knots:[[240,95,136],[365,95,136]],end:370},
    {zone:'right',knots:[[660,151,137],[940,151,137],[1220,145,161],[1470,129,122],[1700,158,140]],end:1810}]},
  {id:'audit-head-right',split:'audit',description:'brief head press then sustained low right-cheek arc and return',actions:[
    {zone:'head',knots:[[220,128,41],[350,128,41],[530,114,53]],end:590},
    {zone:'right',knots:[[755,154,139],[1105,154,139],[1425,131,153],[1700,159,144],[1945,146,132]],end:2010}]},
  {id:'final-left-head-right',split:'final',description:'left hold then crown reversal interrupted by a right-edge touch',actions:[
    {zone:'left',knots:[[125,93,133],[355,93,133],[555,111,124]],end:675},
    {zone:'head',knots:[[760,124,41],[970,138,48],[1185,103,63]],end:1260,cancel:true},
    {zone:'right',knots:[[1330,209,134],[1600,209,134],[1885,180,120],[2050,195,141]],end:2100}]}
];
function eventsFor(actions) {
  const events = [];
  for (const [i,action] of actions.entries()) {
    const {knots,end,cancel} = action, id=i+1;
    const add=(tMs,type,x,y)=>events.push({tMs,type,id,x,y});
    add(knots[0][0],'down',knots[0][1],knots[0][2]);
    for(let k=1;k<knots.length;k++) {
      const [t0,x0,y0]=knots[k-1],[t1,x1,y1]=knots[k];
      if(x0===x1 && y0===y1) continue;
      const count=Math.ceil((t1-t0)*120/1000);
      for(let n=1;n<=count;n++) {
        const fraction=n/count, f=fraction*fraction*(3-2*fraction);
        add(t0+fraction*(t1-t0),'move',x0+(x1-x0)*f,y0+(y1-y0)*f);
      }
    }
    add(end,cancel?'cancel':'up',knots.at(-1)[1],knots.at(-1)[2]);
  }
  return events;
}

const mime={'.mjs':'text/javascript','.json':'application/json','.png':'image/png'};
const consumed=new Map();
const server=createServer(async (req,res)=>{
  try {
    const p=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(p==='/') {res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><title>Photometric replay</title>');return;}
    const file=resolve(root,'.'+p);
    if(!file.startsWith(resolve(root)+sep)||!mime[extname(file)]) throw Error('Unmapped file');
    const bytes=await readFile(file);
    consumed.set(p,sha(bytes));
    res.writeHead(200,{'Content-Type':mime[extname(file)]});res.end(bytes);
  } catch {res.writeHead(404);res.end();}
});
await mkdir(join(out,'frames'),{recursive:true});
await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE||'playwright');
let browser;
try {
  browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH||undefined});
  const manifest={schema:'luis.temporal-captures.v1',width:570,height:475,fps,durationMs:endMs,
    viewport:[24,15,537,415],browser:browser.version(), clips:[]};
  const written=new Set();
  for(const spec of clips) {
    const events=eventsFor(spec.actions);
    const clip={...spec,eventsSha256:sha(JSON.stringify(events)), eventCount:events.length,frames:[]};
    for(const hz of [60,30]) {
      const page=await browser.newPage();
      await page.goto('http://127.0.0.1:'+server.address().port+'/');
      await page.evaluate(async events=>{
        const {createReplay}=await import('/skeletal-player/benchmark/replay.mjs');
        const {createSkeletalRenderer}=await import('/skeletal-player/renderer.mjs');
        const {controls,dispatch}=await createReplay();
        const canvas=document.createElement('canvas');
        const app=await createSkeletalRenderer(canvas);
        const ctx=canvas.getContext('2d');
        let next=0;
        window.take=async time=>{
          while(next<events.length && events[next].tMs<=time+1e-7) {
            const e=events[next++];dispatch(e,e.tMs);
          }
          const state=controls.sample(time),pose=app.draw(state.offsets,state.dynamics);
          const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
          const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',rgba));
          return {tMs:time,phase:state.phase,zone:state.zone||null,skull:pose.byId.get('skull').skin,
            rgbaSha256:Array.from(hash,x=>x.toString(16).padStart(2,'0')).join('')};
        };
        window.png=()=>canvas.toDataURL('image/png').split(',')[1];
      },events);
      for(let i=0;i<=endMs*hz/1000;i++) {
        const frame=await page.evaluate(t=>window.take(t),i*1000/hz);
        if(hz===30) {
          assert.deepEqual(frame, Object.fromEntries(Object.entries(clip.frames[i*2]).filter(([k])=>k!=='file')),
            spec.id+' differs at '+frame.tMs+' ms');
          continue;
        }
        frame.file='frames/'+frame.rgbaSha256+'.png';
        if(!written.has(frame.file)) {
          const data=await page.evaluate(()=>window.png());
          await writeFile(join(out,frame.file),Buffer.from(data,'base64'));
          written.add(frame.file);
        }
        clip.frames.push(frame);
      }
      await page.close();
    }
    assert.equal(clip.frames[0].rgbaSha256,clip.frames.at(-1).rgbaSha256,'Missing recovery in '+spec.id);
    for(const {zone} of spec.actions) assert(clip.frames.some(f=>f.zone===zone && ['press','drag'].includes(f.phase)));
    clip.common30HzVerified=(clip.frames.length+1)/2;
    manifest.clips.push(clip);
    console.log(spec.id,clip.frames.length,'60 Hz frames and',clip.common30HzVerified,'independently verified 30 Hz samples');
  }
  manifest.uniqueRgbaFrames=written.size;
  manifest.sourcesSha256=Object.fromEntries([...consumed].sort(([a],[b])=>a.localeCompare(b)));
  manifest.captureScriptSha256=sha(await readFile(fileURLToPath(import.meta.url)));
  await writeFile(join(out,'manifest.tmp.json'),JSON.stringify(manifest)+'\n');
  await rename(join(out,'manifest.tmp.json'),join(out,'manifest.json'));
}finally {
  await browser?.close();
  await new Promise(done=>server.close(done));
}
