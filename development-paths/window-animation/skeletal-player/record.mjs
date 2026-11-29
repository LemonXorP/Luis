import {createRequire} from 'node:module';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here=new URL('./',import.meta.url), root=new URL('../',here);
const mime={mjs:'text/javascript',js:'text/javascript',css:'text/css',png:'image/png',json:'application/json',html:'text/html'};
const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
const folder=await mkdtemp(join(tmpdir(),'skeletal-playback-'));
const fps=30;
try {
  const page=await browser.newPage({viewport:{width:680,height:840},deviceScaleFactor:1});
  await page.route('http://player.test/**',async route=>{
    const path=new URL(route.request().url()).pathname.slice(1);
    if (/\/reaction-(poster\.jpg|comparison\.mp4)$/.test(path)) return route.fulfill({status:204,body:''});
    const file=new URL(path.endsWith('/') ? path+'index.html':path,root);
    if (!file.href.startsWith(root.href)) return route.abort();
    await route.fulfill({body:await readFile(file),contentType:mime[file.pathname.split('.').pop()]});
  });
  await page.goto('http://player.test/skeletal-player/');
  await page.waitForSelector('#stage[data-ready="true"]');
  // Use the same framing as the attached portrait and keep a 1:1 CSS pixel capture.
  await page.addStyleTag({content:'#stage {width:474px;height:366px} .workspace {display:block}'});
  await page.locator('label[for=bones]').click();
  const stage=page.locator('#stage'), duration=Number(await page.locator('#timeline').getAttribute('max'));
  const frames=Math.round(duration*fps/1000)+1;
  for(let i=0;i<frames;i++){
    const t=i*1000/fps;
    await page.evaluate(async t=>{
      const bar=document.querySelector('#timeline');
      bar.value=String(Math.round(t)); bar.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    },t);
    const screenshot=await stage.screenshot({animations:'disabled',type:'png'});
    const jpeg=await page.evaluate(async ({encoded,t})=>{
      const rig=new Image(); rig.src='data:image/png;base64,'+encoded; await rig.decode();
      const c=document.createElement('canvas');c.width=1016;c.height=466;
      const g=c.getContext('2d');g.fillStyle='#f5f3ee';g.fillRect(0,0,c.width,c.height);
      g.font='bold 24px system-ui';g.fillStyle='#272722';g.fillText('杏栗 · 2D 骨骼回放',22,33);
      const phase=['摸摸头','揉左颊','揉右颊'][Math.min(2,Math.floor(t/2400))];
      g.font='17px system-ui';g.textAlign='right';g.fillText(phase+'   '+(t/1000).toFixed(2)+' s',994,32);
      g.textAlign='left';g.font='bold 16px system-ui';g.fillText('角色画面',22,65);g.fillText('同帧骨骼与触点',520,65);
      g.drawImage(document.querySelector('#character'),24,15,537,415,22,77,474,366);
      g.drawImage(rig,520,77,474,366);
      return c.toDataURL('image/jpeg',.94).split(',')[1];
    },{encoded:screenshot.toString('base64'),t});
    await writeFile(join(folder,String(i).padStart(4,'0')+'.jpg'),Buffer.from(jpeg,'base64'));
  }
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-framerate',String(fps),'-i',join(folder,'%04d.jpg'),
    '-c:v','libx264','-crf','18','-pix_fmt','yuv420p','-movflags','+faststart',fileURLToPath(new URL('interaction.mp4',here))]);
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height,nb_frames,r_frame_rate','-of','json',fileURLToPath(new URL('interaction.mp4',here))]));
  if(Number(probe.streams[0].nb_frames)!==frames) throw Error('Encoded frame count mismatch');
  console.log(probe.streams[0]);
  // Freeze a real player frame and switch its normal view control, preserving registration.
  const study = await page.evaluate(async () => {
    const timeline = document.querySelector('#timeline');
    timeline.value = '3450';
    timeline.dispatchEvent(new Event('input', {bubbles:true}));
    const sheet = document.createElement('canvas');
    sheet.width = 1176;
    sheet.height = 352;
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = '#f5f3ee';
    ctx.fillRect(0,0,sheet.width,sheet.height);
    const views = [['composite','合成'], ['hair','头发'], ['face','脸部']];
    for (const [i,[value,title]] of views.entries()) {
      document.querySelector('input[name="layer-view"][value="'+value+'"]').click();
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      if (document.querySelector('#stage').dataset.view !== value || timeline.value !== '3450') {
        throw Error('Layer study changed pose or selected the wrong material');
      }
      const x = 12 + 388 * i;
      ctx.fillStyle = '#302b26';
      ctx.font = 'bold 18px system-ui';
      ctx.fillText(title,x,30);
      ctx.fillStyle = '#585551';
      ctx.fillRect(x,48,376,291);
      ctx.drawImage(document.querySelector('#character'),24,15,537,415,x,48,376,291);
    }
    return sheet.toDataURL('image/png').split(',')[1];
  });
  await writeFile(new URL('layer-study.png',here), Buffer.from(study,'base64'));
} finally {
  await browser.close();
  await rm(folder,{recursive:true,force:true});
}
