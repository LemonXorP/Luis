// Render the archived player at explicitly requested logical times. This is a
// counterfactual measurement of the command path, not a throughput measurement.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs,promisify} from 'node:util';

const {values} = parseArgs({options:{trace:{type:'string'},out:{type:'string'},source:{type:'string'},templates:{type:'boolean'}}});
if (!values.out || Boolean(values.trace) === Boolean(values.templates))
  throw Error('Supply --out DIR and either --trace trace.json or --templates');
const out=resolve(values.out);
const archived=values.source||'ed7ac8a55c2d3bd70812b41b58ebb44be66d012f';
if(archived!=='working' && !/^[0-9a-f]{7,40}$/.test(archived))throw Error('Supply a Git SHA or working');
const root='development-paths/window-animation/';
const here=fileURLToPath(new URL('.',import.meta.url));
const exec=promisify(execFile);
const sha=data=>createHash('sha256').update(data).digest('hex');
const types={'.mjs':'text/javascript','.json':'application/json','.png':'image/png'};
const cached=new Map();
const server=createServer(async(req,res)=>{
  try {
    const p=new URL(req.url,'http://localhost').pathname;
    if(p==='/'){res.end('<!doctype html>');return;}
    if(!/^\/[a-zA-Z0-9_./-]+$/.test(p) || !types[extname(p)]) throw Error('Not a player resource');
    if(!cached.has(p)){
      const blob=archived==='working' ? await readFile(resolve(here,'../..','.'+p)) :
        (await exec('git',['show',archived+':'+root+p.slice(1)],{cwd:here,encoding:'buffer',maxBuffer:8*1024*1024})).stdout;
      cached.set(p,blob);
    }
    res.writeHead(200,{'Content-Type':types[extname(p)]});res.end(cached.get(p));
  } catch {res.writeHead(404);res.end();}
});
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE||'playwright');
const traceBytes=values.trace ? await readFile(values.trace) : null;
const trace=traceBytes && JSON.parse(traceBytes);
let rect=[0,0,570,475],strokes=[];
const zones=['head','left','right'];
if(trace){
  rect=trace.viewport.art;
  let active;
  for(const [i,raw] of trace.dispatches.entries()){
    const e={...raw};
    // Legacy pointer-up forwards its final coordinate without an explicit time.
    // The production default reads performance.now(), immediately before up.
    if(e.tMs===undefined && e.type==='move' && trace.dispatches[i+1]?.type==='up')
      e.tMs=trace.dispatches[i+1].tMs;
    if(!Number.isFinite(e.tMs))throw Error('Missing dispatch timestamp');
    if(e.type==='down') {
      if(active)throw Error('Overlapping source contacts');
      active=[];strokes.push(active);
    }
    if(!active)throw Error('Dispatched input outside a source contact');
    active.push(e);
    if(e.type==='up')active=null;
  }
  if(active||strokes.length!==3)throw Error('Expected three complete native gestures');
} else {
  for(const [x,y] of [[274,145],[221,326],[357,326]])strokes.push([{type:'down',id:1,x,y,tMs:0}]);
}
let browser;
await mkdir(join(out,'frames'),{recursive:true});
try {
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH||undefined});
  const manifest={renderer:archived,browser:browser.version(),traceSha256:traceBytes&&sha(traceBytes),clips:[]};
  const written=new Set();
  for(const [zi,stroke] of strokes.entries()){
    if(values.templates && zi===0)continue;
    const zone=zones[zi];
    const origin=stroke[0].tMs;
    const last=stroke.at(-1).tMs;
    const page=await browser.newPage();
    await page.goto('http://127.0.0.1:'+server.address().port+'/');
    await page.evaluate(async({stroke,rect})=>{
      const {CharacterTouchModel}=await import('/skeletal-player/gesture.mjs');
      const config=await(await fetch('/examples/apricot/character.json')).json();
      const {createSkeletalRenderer}=await import('/skeletal-player/renderer.mjs');
      const model=new CharacterTouchModel(config.touchZones,{touchReturnMs:config.interruptRules.touchReturnMs});
      const canvas=document.createElement('canvas');
      const renderer=await createSkeletalRenderer(canvas,{backend:'cpu'});
      const ctx=canvas.getContext('2d');
      let i=0;
      window.sample=async now=>{
        while(i<stroke.length && stroke[i].tMs<=now+1e-7){
          const e=stroke[i++];
          if(e.type==='down')model.down(e.id,e.x,e.y,{left:rect[0],top:rect[1],width:rect[2],height:rect[3]},e.tMs);
          else if(e.type==='move')model.move(e.id,e.x,e.y,e.tMs);
          else if(e.type==='up')model.up(e.id,e.tMs);
          else throw Error('Unknown dispatch '+e.type);
        }
        const f=model.sample(now);
        const pose=renderer.draw(f.offsets,f.dynamics);
        const rgba=ctx.getImageData(0,0,570,475).data;
        const hash=await crypto.subtle.digest('SHA-256',rgba);
        return {zone:f.zone,phase:f.phase,offsets:f.offsets,dynamics:f.dynamics,skull:pose.byId.get('skull').skin,
          sha:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')};
      };
      window.snapshot=()=>canvas.toDataURL('image/png').split(',')[1];
    },{stroke,rect});
    const fps=values.templates?1000:60;
    const first=values.templates?0:origin-100;
    const count=values.templates?151:Math.ceil((last-first+300)*fps/1000)+1;
    const clip={zone,originMs:origin,hz:fps,inputEvents:stroke.length,frames:[]};
    for(let i=0;i<count;i++){
      const tMs=first+i*1000/fps;
      const f=await page.evaluate(t=>window.sample(t),tMs);
      if(f.zone && f.zone!==zone)throw Error('Input routed to unexpected zone '+f.zone);
      const image='frames/'+f.sha+'.png';
      if(!written.has(image)){
        await writeFile(join(out,image),Buffer.from(await page.evaluate(()=>window.snapshot()),'base64'));
        written.add(image);
      }
      clip.frames.push({tMs,relativeMs:tMs-origin,image,...f});
    }
    manifest.clips.push(clip);
    await page.close();
  }
  manifest.sourceSha256=Object.fromEntries([...cached].map(([p,b])=>[p,sha(b)]));
  await writeFile(join(out,'manifest.json'),JSON.stringify(manifest)+'\n');
} finally {await browser?.close();await new Promise(ok=>server.close(ok));}
