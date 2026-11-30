import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {extname} from 'node:path';
import {fileURLToPath} from 'node:url';

const {chromium}=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const player=new URL('../player/',import.meta.url);
const types={'.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.wav':'audio/wav'};
const server=createServer(async(req,res)=>{
  const name=new URL(req.url,'http://localhost').pathname.slice(1) || 'index.html';
  try {
    const target=new URL(name,player);
    if(!target.href.startsWith(player.href)) throw Error();
    const bytes=await readFile(target);
    res.writeHead(200,{'Content-Type':types[extname(target.pathname)] || 'application/octet-stream'});res.end(bytes);
  } catch {res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH,args:['--enable-unsafe-swiftshader']});
const report={browser:browser.version(),viewports:[]};
const fixture=JSON.parse(await readFile(new URL('zerolan-play-speech.json',import.meta.url)));
const greeting=fileURLToPath(new URL('assets/greeting.wav',player));
async function ready(page,url){
  await page.goto(url);
  await page.locator('#stage[data-ready="true"]').waitFor();
}
async function shot(page,input) {
  await page.evaluate(value=>window.fullbodyVTuber.seek({timeMs:0,reduced:true,...value}),input);
  return (await page.locator('#stage').screenshot()).toString('base64');
}
async function delta(page,a,b) {
  return page.evaluate(async ([left,right])=>{
    async function pixels(data){
      const img=new Image();
      img.src='data:image/png;base64,'+data;
      await img.decode();
      const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
      return {rgba:ctx.getImageData(0,0,img.width,img.height).data,w:img.width,h:img.height};
    }
    const [one,two]=await Promise.all([pixels(left),pixels(right)]);
    let changed=0,x0=one.w,x1=-1,y0=one.h,y1=-1;
    for(let i=0;i<one.rgba.length;i+=4) {
      const d=Math.max(...[0,1,2].map(c=>Math.abs(one.rgba[i+c]-two.rgba[i+c])));
      if(d<=10)continue;
      const x=(i/4)%one.w,y=Math.floor(i/4/one.w);changed++;
      x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
    }
    return {changed,bounds:changed?[x0,y0,x1,y1]:null,stage:[one.w,one.h]};
  },[a,b]);
}
async function meshBenchmark(page) {
  // Signed area and principal stretches are evaluated on the two triangles actually drawn for each quad.
  return page.evaluate(()=>{
    const cols=22,ys=WhaleAvatar.rowPositions,rows=ys.length-1,points=new Float64Array((cols+1)*(rows+1)*2);
    const neutral=new Float64Array(points.length),rest=WhaleAvatar.pose({timeMs:0,reduced:true});
    for(let y=0;y<=rows;y++)for(let x=0;x<=cols;x++)WhaleAvatar.deform(x/cols,ys[y],rest,neutral,2*(y*(cols+1)+x));
    const ratio=1161/1355;
    let minArea=Infinity,maxStretch=0,maxSoleShift=0,poses=0;
    function triangle(i,j,k) {
      const dx=neutral[j]-neutral[i],dy=neutral[k+1]-neutral[i+1];
      const a=(points[j]-points[i])/dx,b=(points[j+1]-points[i+1])/dx/ratio;
      const restShear=(neutral[k]-neutral[i])*ratio/dy;
      const c=(points[k]-points[i])/dy*ratio-a*restShear,d=(points[k+1]-points[i+1])/dy-b*restShear;
      const area=a*d-b*c;
      minArea=Math.min(minArea,area);
      const trace=a*a+b*b+c*c+d*d;
      const singular=Math.sqrt((trace+Math.sqrt(Math.max(0,trace*trace-4*area*area)))/2);
      maxStretch=Math.max(maxStretch,singular);
    }
    for(const action of ['nod','bow','blink'])for(const lookX of [-1,0,1])for(const lookY of [-1,0,1])for(let n=0;n<=20;n++) {
      const p=WhaleAvatar.pose({timeMs:n*205,action,actionMs:n*WhaleAvatar.lengths[action]/20,lookX,lookY});
      for(let y=0;y<=rows;y++)for(let x=0;x<=cols;x++){
        const i=2*(y*(cols+1)+x);
        WhaleAvatar.deform(x/cols,ys[y],p,points,i);
        if(ys[y]>=.95)maxSoleShift=Math.max(maxSoleShift,Math.hypot((points[i]-neutral[i])*1161,(points[i+1]-neutral[i+1])*1355));
      }
      for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
        const a=2*(y*(cols+1)+x),b=a+2,c=a+2*(cols+1),d=c+2;
        triangle(a,b,c);triangle(d,c,b);
      }
      poses++;
    }
    const reg=WhaleAvatar.registration;
    const landmarks=reg.masterY.slice(1,-1).map((source,i)=>({sourceY:source,referenceY:reg.refY[i],displayY:+(neutral[2*ys.indexOf(source/1355)*(cols+1)+1]*1355).toFixed(3)}));
    return {poses,trianglesPerPose:cols*rows*2,landmarks,widthScale:reg.widthScale,minimumSignedAreaRatio:+minArea.toFixed(4),maximumPrincipalStretch:+maxStretch.toFixed(4),maximumSoleVertexShiftPx:+maxSoleShift.toFixed(4)};
  });
}
try {
  for(const width of [390,1050]) {
    const page=await browser.newPage({viewport:{width,height:800}});
    const errors=[],outside=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>{if(!req.url().startsWith(origin)&&!req.url().startsWith('data:'))outside.push(req.url());});
    await ready(page,origin);
    const stage=page.locator('#stage'),status=page.locator('#status');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    const neutral=await shot(page,{});
    const blink=await delta(page,neutral,await shot(page,{action:'blink',actionMs:180}));
    const mouth=await delta(page,neutral,await shot(page,{mouth:1}));
    const halfMouth=await delta(page,neutral,await shot(page,{mouth:.45}));
    const bow=await delta(page,neutral,await shot(page,{action:'bow',actionMs:825}));
    const returned=await delta(page,neutral,await shot(page,{action:'bow',actionMs:1650}));
    assert(blink.changed>100 && mouth.changed>8 && bow.changed>2000);
    assert.equal(returned.changed,0);
    assert(halfMouth.changed>0 && halfMouth.changed<mouth.changed && (halfMouth.bounds[3]-halfMouth.bounds[1])<(mouth.bounds[3]-mouth.bounds[1]));
    assert((blink.bounds[1]+blink.bounds[3])/2<(mouth.bounds[1]+mouth.bounds[3])/2);
    assert(bow.bounds[3]<bow.stage[1]*.91);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(()=>fullbodyVTuber.resume());
    const rect=await stage.boundingBox();
    await page.mouse.move(rect.x+rect.width*.86,rect.y+rect.height*.24);
    await page.waitForTimeout(450);
    const followed=await delta(page,neutral,(await stage.screenshot()).toString('base64'));
    assert(followed.changed>1500);
    await page.mouse.move(rect.x+rect.width*.5,rect.y+rect.height+3);
    await page.waitForTimeout(1800);
    const recentered=await delta(page,neutral,(await stage.screenshot()).toString('base64'));
    assert(recentered.changed<12);
    await page.emulateMedia({reducedMotion:'no-preference'});
    for(const [name,label] of [['nod','点头中'],['bow','鞠躬中'],['blink','眨眼中']]) {
      await page.locator('#act-'+name).click();assert.equal(await status.textContent(),label);
      await stage.locator('xpath=self::*[@data-action="idle"]').waitFor();
    }
    await page.locator('#act-mouth').click();
    await page.waitForFunction(()=>document.querySelector('#stage').dataset.voice==='audio-rms');
    assert((await page.locator('#subtitle').innerText()).includes('蓝鲸'));
    const audioTrace=await page.evaluate(()=>new Promise(resolve=>{
      const values=[], stage=document.querySelector('#stage');
      function sample() {
        if(stage.dataset.voice==='off'){
          const silent=values.filter(value=>value<.1).length;
          const open=values.filter(value=>value>.6).length;
          resolve({frames:values.length,peak:Math.max(...values),quietFrames:silent,openFrames:open});return;
        }
        values.push(+stage.dataset.mouth);requestAnimationFrame(sample);
      }
      sample();
    }));
    assert(audioTrace.peak>.7 && audioTrace.quietFrames>0 && audioTrace.openFrames>0);
    await page.locator('#act-mouth').click();
    await page.waitForSelector('#stage[data-voice="audio-rms"]');
    await page.locator('#act-mouth').click();
    assert.equal(await status.textContent(),'待机');
    await page.locator('#audio-file').setInputFiles(greeting);
    await page.waitForFunction(()=>document.querySelector('#stage').dataset.voice==='audio-rms' && Number(document.querySelector('#stage').dataset.mouth)>.1);
    await page.waitForSelector('#stage[data-voice="off"]',{timeout:7000});
    assert(await page.evaluate(frame=>ZerolanSpeech.receive(frame),fixture));
    await page.waitForSelector('#stage[data-voice="timed"]');
    assert.equal(await page.locator('#subtitle').innerText(),fixture.data.transcript);
    await page.waitForSelector('#stage[data-voice="off"]');
    assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
    report.viewports.push({width,height:800,renderer:await stage.getAttribute('data-renderer'),blink,halfMouth,mouth,bow,returned,followed,recentered,audioTrace,gestureButtons:3,spokenGreeting:true,userAudioRMS:true,timedProtocol:true,pageErrors:errors,externalRequests:outside});
    if(!report.mesh) report.mesh=await meshBenchmark(page);
    assert(report.mesh.minimumSignedAreaRatio>0 && report.mesh.maximumPrincipalStretch<2 && report.mesh.maximumSoleVertexShiftPx===0);
    assert(report.mesh.landmarks.every(({displayY,referenceY})=>Math.abs((displayY-7)/1328-(referenceY-54)/285)<.000001));
    await page.close();
  }
  const page=await browser.newPage();
  await ready(page,new URL('index.html',player).href);
  assert.equal(await page.locator('#stage').getAttribute('data-renderer'),'canvas2d');
  await page.locator('#act-mouth').click();
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.voice==='audio-envelope' && Number(document.querySelector('#stage').dataset.mouth)>.1);
  await page.waitForSelector('#stage[data-voice="off"]');
  report.localFile={renderer:'canvas2d',greeting:'audio-envelope'};
  console.log(JSON.stringify(report,null,2));
  if(process.argv.includes('--write')) await writeFile(new URL('browser-results.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
} finally {await browser.close();server.close();}
