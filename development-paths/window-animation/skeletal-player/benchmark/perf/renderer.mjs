// Compare the actual rendered canvas with the previous release, in one browser.
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {extname,resolve,sep} from 'node:path';
import {parseArgs} from 'node:util';
import assert from 'node:assert/strict';

const {values}=parseArgs({options:{out:{type:'string'}}});
const base='ed7ac8a55c2d3bd70812b41b58ebb44be66d012f';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const git=promisify(execFile),hash=b=>createHash('sha256').update(b).digest('hex');
const sources={before:{},after:{}},types={'.mjs':'text/javascript','.png':'image/png','.json':'application/json'};
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/'){res.end('<!doctype html><meta charset=utf-8>');return;}
    const slash=url.pathname.indexOf('/',1),version=url.pathname.slice(1,slash),path=url.pathname.slice(slash+1);
    const disk=resolve(root,path);
    if(!(version in sources)||!disk.startsWith(resolve(root)+sep))throw Error('Unknown file');
    const bytes=version==='before'?(await git('git',['show',base+':development-paths/window-animation/'+path],
      {cwd:root,encoding:'buffer',maxBuffer:5*1024*1024})).stdout:await readFile(disk);
    sources[version][path]=hash(bytes);
    res.writeHead(200,{'Content-Type':types[extname(path)]});res.end(bytes);
  }catch{res.writeHead(404);res.end();}
});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE||'playwright');
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH||undefined});
  const startup=[];
  for(const prewarm of [false,true,true,false,false,true,true,false]){
    const page=await browser.newPage();
    await page.goto('http://127.0.0.1:'+server.address().port);
    startup.push(await page.evaluate(async prewarm=>{
      const {createSkeletalRenderer}=await import('/after/skeletal-player/renderer.mjs');
      const canvas=document.createElement('canvas');
      const start=performance.now();
      const player=await createSkeletalRenderer(canvas,{backend:'gpu',prewarm});
      const ready=performance.now();
      const ctx=canvas.getContext('2d');
      player.draw({head:{x:.00001,y:.0002}}, {pressure:{head:.01}});
      const submitted=performance.now();
      ctx.getImageData(285,300,1,1);
      const complete=performance.now();
      const ms=x=>+x.toFixed(3);
      return {prewarm,readyMs:ms(ready-start),warmupMs:ms(player.warmupMs),
        firstSubmitMs:ms(submitted-ready),firstSynchronizedMs:ms(complete-ready)};
    },prewarm));
    await page.close();
  }
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port);
  const data=await page.evaluate(async()=>{
    const apps={};
    for(const version of ['before','after']){
      const {createSkeletalRenderer}=await import('/'+version+'/skeletal-player/renderer.mjs');
      const canvas=document.createElement('canvas'),app=await createSkeletalRenderer(canvas);
      if(version==='after' && app.backend!=='webgl2')throw Error('Expected hardware path: '+app.fallbackReason);
      apps[version]={app,canvas,ctx:canvas.getContext('2d')};
    }
    const {createReplay}=await import('/after/skeletal-player/benchmark/replay.mjs');
    // The replay utility accepts a path prefix for loading the release's unmodified controller.
    const {controls,dispatch}=await createReplay('/after');
    const events=[];
    for(const [i,[x,y]] of [[120,52],[93,136],[151,136]].entries()){
      const start=200+900*i,id=i+1;
      const add=(t,type,px,py)=>events.push({tMs:start+t,type,id,x:px,y:py});
      add(0,'down',x,y);
      for(let n=1;n<=26;n++){
        const k=n/26,side=i===2?-1:1;
        add(120+n*14,'move',x+side*23*Math.sin(2*Math.PI*k),y+7*Math.sin(Math.PI*k));
      }
      add(560,'up',x,y);
    }
    let e=0;const frames=[];
    for(let n=0;n<=180;n++){
      const t=n*1000/60;
      while(e<events.length && events[e].tMs<=t+1e-7){dispatch(events[e],events[e].tMs);e++;}
      frames.push(controls.sample(t));
    }
    const quality={};
    for(const view of ['composite','face','hair']){
      let worstPoint;let sum=0,max=0,channels=0,over3=0,fixedMax=0,neutralMax=0,alphaMax=0;
      for(let i=0;i<frames.length;i+=3){
        const f=frames[i];
        const images=Object.values(apps).map(({app,ctx})=>{
          app.draw(f.offsets,f.dynamics,view);return ctx.getImageData(0,0,570,475).data;
        });
        const [a,b]=images;
        for(let j=0;j<a.length;j+=4){
          const aa=a[j+3]/255,ba=b[j+3]/255;
          alphaMax=Math.max(alphaMax,Math.abs(a[j+3]-b[j+3]));
          for(let k=0;k<4;k++){
            // Hidden straight RGB of an almost-transparent edge can differ by
            // 255 even when its displayed contribution differs by only one.
            const diff=k===3?Math.abs(a[j+k]-b[j+k]):Math.abs(a[j+k]*aa-b[j+k]*ba);
            if(diff>max) worstPoint={tick:i,x:(j/4)%570,y:Math.floor(j/4/570),cpu:Array.from(a.slice(j,j+4)),gpu:Array.from(b.slice(j,j+4))};
            sum+=diff;max=Math.max(max,diff);if(diff>3)over3++;channels++;
            if(view==='composite' && j>=4*570*419)fixedMax=Math.max(fixedMax,diff);
            if(view==='composite' && (i===0 || i===180))neutralMax=Math.max(neutralMax,diff);
          }
        }
      }
      quality[view]={worstPoint,frames:61,channels,maxPremultiplied255:+max.toFixed(5),meanPremultiplied255:+(sum/channels).toFixed(6),
        channelsOver3:over3,maxAlpha255:alphaMax,...(view==='composite'?{sillAndBelowMax255:fixedMax,neutralMax255:neutralMax}:{})};
    }
    const times={before:[],after:[]};
    // Alternate the first renderer for each repetition. Time a changing pose
    // and a dependent pixel read that waits for submitted GPU work to finish.
    const active=frames.filter(f=>f.transitioning);
    for(let it=0;it<3;it++){
      for(const name of it%2?['after','before']:['before','after']){
        const {app,ctx}=apps[name];let previous;
        for(const f of active) {
          const s=performance.now(),pose=app.draw(f.offsets,f.dynamics,'composite');
          ctx.getImageData(280,300,1,1);
          if(it && pose!==previous)times[name].push(performance.now()-s);
          previous=pose;
        }
      }
    }
    const timing={};
    for(const [version,t] of Object.entries(times)){
      t.sort((a,b)=>a-b);
      const q=p=>+t[Math.min(t.length-1,Math.floor(t.length*p))].toFixed(3);
      timing[version]={samples:t.length,p50Ms:q(.5),p95Ms:q(.95),maxMs:q(1),above16_67:t.filter(x=>x>1000/60).length};
    }
    return {quality,timing,events,backend:apps.after.app.backend};
  });
  const q=data.quality;
  assert(Object.values(q).every(v=>v.maxPremultiplied255<=3),'Visible output changed by over 3 levels');
  assert.equal(q.composite.neutralMax255,0);assert.equal(q.composite.sillAndBelowMax255,0);
  const report={schema:'luis.renderer-parity-and-time.v1',baseline:base,browser:browser.version(),
    protocol:'Three 60 Hz gesture paths from the production controller. Pixel parity checks every third sample for composite, face and hair, in premultiplied display space at source resolution. Timing uses all changing frames, a dependent 1-pixel read, one warm-up and two measured alternating release orders. Desktop offscreen diagnostic; use simulator traces for interactive FPS.',
    startup, ...data,sourcesSha256:sources};
  console.log(JSON.stringify({quality:q,timing:data.timing,backend:data.backend}));
  if(values.out)await writeFile(values.out,JSON.stringify(report,null,2)+'\n');
}finally{await browser?.close();await new Promise(ok=>server.close(ok));}
