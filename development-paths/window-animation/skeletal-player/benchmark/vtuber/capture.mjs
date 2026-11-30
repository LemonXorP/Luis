// Sample both modes on the production controller/renderer and the original frozen gesture tapes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options: {out:{type:'string'}, tapes:{type:'string'}, demoOnly:{type:'boolean'}}});
if (!values.out || !values.tapes) throw Error('Supply --out CACHE and --tapes the original temporal capture manifest.');
const cache = resolve(values.out);
const root = fileURLToPath(new URL('../../../',import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');
const base = JSON.parse(await readFile(values.tapes));
const original = JSON.parse(await readFile(new URL('../temporal/results/report.json',import.meta.url)));
const show = {id:'show',durationMs:11600,actions:[
  {zone:'head',knots:[[2400,119,55],[3800,119,55],[4350,150,61],[4800,111,50]],end:4950},
  {zone:'left',knots:[[5600,92,137],[6400,92,137],[7000,121,137],[7480,79,140]],end:7650},
  {zone:'right',knots:[[8300,150,137],[9100,150,137],[9770,122,130],[10250,161,140]],end:10450},
]};
function eventsFor(actions) {
  const events = [];
  for (const [index,{knots,end,cancel}] of actions.entries()) {
    const id=index+1;
    const add=(tMs,type,x,y)=>events.push({tMs,type,id,x,y});
    add(knots[0][0],'down',knots[0][1],knots[0][2]);
    for (let k=1;k<knots.length;k++) {
      const [t0,x0,y0]=knots[k-1],[t1,x1,y1]=knots[k];
      if (x0===x1 && y0===y1) continue;
      const count=Math.ceil((t1-t0)*120/1000);
      for (let n=1;n<=count;n++) {
        const fraction=n/count, f=fraction*fraction*(3-2*fraction);
        add(t0+fraction*(t1-t0),'move',x0+(x1-x0)*f,y0+(y1-y0)*f);
      }
    }
    add(end,cancel?'cancel':'up',knots.at(-1)[1],knots.at(-1)[2]);
  }
  return events;
}
const mime={'.mjs':'text/javascript','.json':'application/json','.png':'image/png'};
const consumed=new Map(), blobs=new Map();
const server=createServer(async(req,res)=>{
  try {
    const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(path==='/'){res.end('<!doctype html>');return;}
    const file=resolve(root,'.'+path);
    if(!file.startsWith(resolve(root)+sep) || !mime[extname(file)])throw Error('Invalid resource');
    if(!blobs.has(path))blobs.set(path,await readFile(file));
    const bytes=blobs.get(path); consumed.set(path,sha(bytes));
    res.writeHead(200,{'Content-Type':mime[extname(file)]}); res.end(bytes);
  }catch{res.writeHead(404);res.end();}
});
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE||'playwright');
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH});
await mkdir(join(cache,'frames'),{recursive:true});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
const written=new Set();
const manifest={browser:browser.version(),captureScriptSha256:sha(await readFile(fileURLToPath(import.meta.url))),
  tapeCaptureScriptSha256:base.captureScriptSha256, clips:[], show:{}};
try {
  const trials=[['off',show],['on',show]];
  if(!values.demoOnly)for(const clip of base.clips) trials.push(['on',clip]);
  for(const [mode,spec] of trials) {
    const events=eventsFor(spec.actions);
    const eventsSha256=sha(JSON.stringify(events));
    if(spec.id!=='show')assert.equal(eventsSha256,original.sourceClips.find(c=>c.id===spec.id).eventsSha256);
    const out={id:spec.id,split:spec.split,eventsSha256,actions:spec.actions,frames:[]};
    const end=spec.durationMs||2500;
    const clocks=spec.id==='show'?[60]:[60,30];
    for(const hz of clocks) {
      const page=await browser.newPage();
      await page.goto('http://127.0.0.1:'+server.address().port+'/');
      await page.evaluate(async({mode,events})=>{
        const {createReplay}=await import('/skeletal-player/benchmark/replay.mjs');
        const {createSkeletalRenderer}=await import('/skeletal-player/renderer.mjs');
        const {composeVtuberFrame}=await import('/skeletal-player/vtuber-motion.mjs');
        const {controls,dispatch}=await createReplay();
        const canvas=document.createElement('canvas'), app=await createSkeletalRenderer(canvas);
        const context=canvas.getContext('2d');
        let next=0;
        window.sampler={png:()=>canvas.toDataURL('image/png').split(',')[1],backend:app.backend,
          take:async tMs=>{
            while(next<events.length && events[next].tMs<=tMs+1e-7) {
              const event=events[next++];dispatch(event,event.tMs);
            }
            const state=composeVtuberFrame(controls.sample(tMs),tMs,{enabled:mode==='on'});
            const pose=app.draw(state.offsets,state.dynamics);
            const rgba=context.getImageData(0,0,canvas.width,canvas.height).data;
            const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',rgba));
            return {tMs,phase:state.phase,zone:state.zone||null,skull:pose.byId.get('skull').skin,
              performance:state.dynamics.performance||null,pointer:state.contact?[state.contact.x,state.contact.y]:null,
              rgbaSha256:Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('')};
          }};
      },{mode,events});
      manifest.backend=await page.evaluate(()=>window.sampler.backend);
      for(let i=0;i<=Math.round(end*hz/1000);i++) {
        const frame=await page.evaluate(t=>window.sampler.take(t),i*1000/hz);
        frame.file='frames/'+frame.rgbaSha256+'.png';
        if(hz===30){assert.deepEqual(frame,out.frames[i*2]);continue;}
        if(!written.has(frame.file)){
          await writeFile(join(cache,frame.file),Buffer.from(await page.evaluate(()=>window.sampler.png()),'base64'));
          written.add(frame.file);
        }
        out.frames.push(frame);
      }
      await page.close();
    }
    if(spec.id==='show')manifest.show[mode]=out;
    else {out.common30HzVerified=(out.frames.length+1)/2;manifest.clips.push(out);}
    console.log(mode,spec.id,out.frames.length);
    manifest.sourcesSha256=Object.fromEntries([...consumed].sort());
    await writeFile(join(cache,'manifest.json'),JSON.stringify(manifest)+'\n');
  }
  for(const [path,before] of consumed){
    if(sha(await readFile(resolve(root,'.'+path)))!==before)throw Error('Source changed during capture: '+path);
  }
}finally{await browser.close();await new Promise(ok=>server.close(ok));}
