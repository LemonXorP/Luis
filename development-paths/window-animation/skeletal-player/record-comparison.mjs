// Film identical timestamped DOM inputs through both real player builds.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildTrace} from './benchmark/trace.mjs';

const root=new URL('../',import.meta.url), out=new URL('./',import.meta.url);
const old='6803e62a5d2fda966216ae17887f2ab458ecfb21';
const previous=path=>execFileSync('git',['show',old+':development-paths/window-animation/'+path],{cwd:fileURLToPath(root),maxBuffer:4*1024*1024});
const art='skeletal-player/reference-skin/neutral.png';
if (!previous(art).equals(await readFile(new URL(art,root)))) throw Error('The portraits must match before comparing motion');
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
const folder=await mkdtemp(join(tmpdir(),'apricot-reactions-'));
const mime={mjs:'text/javascript',js:'text/javascript',css:'text/css',png:'image/png',json:'application/json',html:'text/html'};
const trace=buildTrace(60);
async function openPlayer(legacy){
  const page=await browser.newPage({viewport:{width:900,height:720}});
  await page.route('http://player.test/**',async route=>{
    let path=new URL(route.request().url()).pathname.slice(1);
    if (/\/reaction-(poster\.jpg|comparison\.mp4)$/.test(path)) return route.fulfill({status:204,body:''});
    if (path.endsWith('/')) path+='index.html';
    const file=new URL(path,root);
    if(!file.href.startsWith(root.href)) return route.abort();
    await route.fulfill({body:legacy?previous(path):await readFile(file),contentType:mime[path.split('.').at(-1)]});
  });
  await page.addInitScript(()=>{
    let id=0,now=0;const queue=new Map();
    Object.defineProperty(performance,'now',{value:()=>now});
    window.requestAnimationFrame=callback=>{queue.set(++id,callback);return id};
    window.cancelAnimationFrame=id=>queue.delete(id);
    window.advanceFrame=(time,events)=>{
      now=time;const stage=document.querySelector('#stage'),box=document.querySelector('#art').getBoundingClientRect();
      for(const e of events) stage.dispatchEvent(new PointerEvent('pointer'+e.type,{
        pointerId:e.id,pointerType:'touch',isPrimary:true,button:0,buttons:['up','cancel'].includes(e.type)?0:1,
        clientX:box.left+e.x*box.width/240,clientY:box.top+e.y*box.height/200,bubbles:true,cancelable:true
      }));
      const batch=[...queue.values()];queue.clear();for(const fn of batch)fn(now);
    };
  });
  await page.goto('http://player.test/skeletal-player/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#stage')?.dataset.ready==='true',null,{polling:25});
  await page.addStyleTag({content:'#art{width:240px!important;height:200px!important}'});
  return page;
}
try{
  const [a,b]=await Promise.all([openPlayer(true),openPlayer(false)]);
  let contact;
  for(const frame of trace.frames){
    for(const e of frame.events) contact=e.type==='down'||e.type==='move'?e:null;
    await Promise.all([a,b].map(page=>page.evaluate(f=>window.advanceFrame(f.tMs,f.events),frame)));
    const oldImage=await a.locator('#character').evaluate(c=>c.toDataURL('image/png').split(',')[1]);
    const picture=await b.evaluate(async ({oldImage,frame,contact})=>{
      const previous=new Image();previous.src='data:image/png;base64,'+oldImage;await previous.decode();
      const current=document.querySelector('#character'),c=document.createElement('canvas');
      if ([0,900,2700,4500,7700].includes(frame.tMs)) {
        const same=current.toDataURL('image/png').split(',')[1]===oldImage;
        const shouldMatch=frame.tMs===0 || frame.tMs===7700;
        if(same!==shouldMatch) throw Error('Old/new poses at '+frame.tMs+' ms must '+(shouldMatch?'match':'differ'));
      }
      c.width=1120;c.height=688;const g=c.getContext('2d');
      g.fillStyle='#f5f3ee';g.fillRect(0,0,c.width,c.height);
      g.fillStyle='#282922';g.font='bold 22px system-ui';g.fillText('杏栗 · 头发与脸部',16,30);
      g.font='17px system-ui';g.textAlign='right';
      const phases={head:'摸头',left:'揉左颊',right:'揉右颊',handoff:'换侧与松手',outside:'从触区外移入'};
      g.fillText(phases[frame.scenario]+'   '+(frame.tMs/1000).toFixed(2)+' s',1104,30);g.textAlign='left';
      g.font='bold 17px system-ui';g.fillText('上一版',16,62);g.fillText('本版 · 发脸独立',568,62);
      // The same fixed crop on each side reveals edges at 2.75× the portrait scale.
      const active = frame.scenario === 'handoff' ? (frame.tMs < 6000 ? 'left' : 'right') : frame.scenario;
      const zoom = {
        head: [173, 210, '铜色刘海与额头'], left: [100, 280, '左鬓发与脸颊'],
        right: [284, 280, '右鬓发与雀斑'], outside: [190, 265, '静息面部'],
      }[active];
      for (const [image,x] of [[previous,16],[current,568]]) {
        g.drawImage(image,24,15,537,415,x,76,537,415);
        g.font='16px system-ui';g.fillStyle='#393d36';
        g.fillText('局部放大 · '+zoom[2],x,521);
        g.drawImage(image,zoom[0],zoom[1],195,51,x,534,537,140);
        if(contact){
          const px=x+contact.x*570/240-24,py=76+contact.y*475/200-15;
          g.save();g.beginPath();g.rect(x,76,537,415);g.clip();g.beginPath();g.arc(px,py,7,0,2*Math.PI);
          g.strokeStyle='#292925';g.lineWidth=3;g.stroke();g.strokeStyle='#fff8ec';g.lineWidth=1.4;g.stroke();g.restore();
        }
      }
      return c.toDataURL('image/jpeg',.94).split(',')[1];
    },{oldImage,frame,contact});
    await writeFile(join(folder,String(frame.index).padStart(4,'0')+'.jpg'),Buffer.from(picture,'base64'));
  }
  const file=fileURLToPath(new URL('reaction-comparison.mp4',out));
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-framerate','60','-i',join(folder,'%04d.jpg'),'-c:v','libx264','-preset','fast','-crf','17','-pix_fmt','yuv420p','-movflags','+faststart',file]);
  const metadata=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=nb_frames,r_frame_rate,width,height','-of','json',file]));
  if(Number(metadata.streams[0].nb_frames)!==trace.frames.length)throw Error('Encoded frames do not match input trace');
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-ss','2.70','-i',file,'-frames:v','1','-q:v','3',fileURLToPath(new URL('reaction-poster.jpg',out))]);
  console.log(metadata.streams[0],createHash('sha256').update(await readFile(file)).digest('hex'));
}finally{
  await browser.close();await rm(folder,{recursive:true,force:true});
}
