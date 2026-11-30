// Run against a served skeletal-player/ URL. Both revisions use the same renderer and plates.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const [, , url, sheetPath] = process.argv;
if (!url) throw Error('Supply the served skeletal-player/ URL.');
const oldRev = 'fa8444f5983108bcd4e7d95806395179f77be7ae';
const path = 'development-paths/window-animation/skeletal-player/player.mjs';
const cwd = fileURLToPath(new URL('../', import.meta.url));
const previous = execFileSync('git',['show',oldRev+':'+path],{cwd,encoding:'utf8'});
const response = await fetch(new URL('player.mjs',url));
if (!response.ok) throw Error('Cannot fetch player.mjs ('+response.status+')');
const current = await response.text();
const browser = await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH});

async function scenario(source, name) {
  const page = await browser.newPage({viewport:{width:390,height:850},reducedMotion:'no-preference'});
  try {
    await page.route('**/player.mjs',route => route.fulfill({contentType:'text/javascript',body:source}));
    await page.addInitScript(() => {
      let now = 10000, next = 0, hidden = false;
      const jobs = new Map();
      Object.defineProperty(performance,'now',{value:()=>now});
      window.requestAnimationFrame = cb => {jobs.set(++next,cb);return next;};
      window.cancelAnimationFrame = id => jobs.delete(id);
      Object.defineProperty(document,'hidden',{get:()=>hidden});
      window.clock = {
        step(delta,render=true) {
          now += delta;
          if (!render) return;
          const callbacks = [...jobs.values()];
          jobs.clear();
          for (const callback of callbacks) callback(now);
        },
        hide(value) {hidden=value;document.dispatchEvent(new Event('visibilitychange'));},
        get pending() {return jobs.size;},
      };
    });
    await page.goto(new URL('?vtuber='+(name==='enable'?'off':'on'),url).href);
    await page.waitForFunction(()=>document.querySelector('#stage')?.dataset.ready==='true',null,{polling:30});
    if (name==='accessibility') {
      const observe = () => page.evaluate(() => {
        clock.step(16);
        const control = document.querySelector('#vtuber');
        return {checked:control.checked,disabled:control.disabled,pending:clock.pending,
          mode:document.querySelector('#stage').dataset.mode};
      });
      const stages = [];
      for (const preference of ['reduce','no-preference']) {
        await page.emulateMedia({reducedMotion:preference});
        await page.waitForFunction(value=>document.querySelector('#vtuber').disabled===value,
          preference==='reduce',{polling:20});
        stages.push(await observe());
      }
      await page.evaluate(()=>{
        document.querySelector('button[data-clip="head"]').click();
        clock.step(300);
        document.querySelector('#play').click();
        clock.step(0);
      });
      for (const preference of ['reduce','no-preference']) {
        await page.emulateMedia({reducedMotion:preference});
        await page.waitForFunction(value=>document.querySelector('#vtuber').disabled===value,
          preference==='reduce',{polling:20});
        stages.push(await observe());
      }
      return stages;
    }
    return await page.evaluate(({name,saveCrop})=>{
      const $ = id => document.getElementById(id);
      const {clock} = window;
      const canvas = $('character'), ctx = canvas.getContext('2d');
      const bytes = () => ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let prior;
      function snapshot() {
        const data = bytes();
        let changed = 0, greenEye = 0;
        for (let i=0; i<data.length; i+=4) {
          if (prior && (data[i]!==prior[i] || data[i+1]!==prior[i+1] ||
              data[i+2]!==prior[i+2] || data[i+3]!==prior[i+3])) changed++;
          const x=(i/4)%canvas.width, y=Math.floor(i/4/canvas.width);
          if (((x>=164 && x<262) || (x>=316 && x<414)) && y>=233 && y<312 &&
              data[i+1]>data[i]+4 && data[i+1]>data[i+2]+25 && data[i+1]>50) greenEye++;
        }
        prior = data;
        const frame={changed,greenEye,position:Number($('timeline').value),mode:$('stage').dataset.mode};
        if (saveCrop) {
          const eyes=Object.assign(document.createElement('canvas'),{width:260,height:90});
          eyes.getContext('2d').drawImage(canvas,158,228,260,90,0,0,260,90);
          frame.crop=eyes.toDataURL();
        }
        return frame;
      }
      const preview = () => document.querySelector('button[data-clip="head"]').click();
      if (['hidePreview','pausePreview','unpaintedSeekTouch'].includes(name)) {
        preview();
        clock.step(1300);
      } else clock.step(1520);
      if (name==='pausedToggle' || name==='pauseBlendResume' || name==='hiddenReplay') {
        preview();clock.step(1520);
        if (name==='pauseBlendResume') {
          $('vtuber').click();clock.step(28);
        }
        if (name==='hiddenReplay') {clock.hide(true);clock.step(3000,false);clock.hide(false);}
        else $('play').click();
        clock.step(0);
        const paused = snapshot();
        clock.step(500);
        const held = snapshot();
        if (name==='pausedToggle') {
          $('vtuber').click();clock.step(0);const off=snapshot(), offJobs=clock.pending;
          $('vtuber').click();clock.step(0);
          return {paused,held,off,offJobs,restored:snapshot(),pending:clock.pending};
        }
        $('play').click();
        clock.step(0);const resumed=snapshot();
        clock.step(100);
        return {paused,held,resumed,next:snapshot(),pending:clock.pending};
      }
      const before = snapshot();
      if (name==='enable' || name==='disable') $('vtuber').click();
      if (name==='preview') preview();
      if (name==='reset') $('reset').click();
      if (name==='hidePreview' || name==='hideManual') {
        clock.step(220,false);clock.hide(true);clock.step(3000,false);clock.hide(false);
      }
      if (name==='pausePreview') {clock.step(220,false);$('play').click();}
      if (name==='unpaintedSeekTouch') {
        $('timeline').value='1520';
        $('timeline').dispatchEvent(new Event('input',{bubbles:true}));
        const rect = $('art').getBoundingClientRect();
        $('stage').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:3,
          isPrimary:true,pointerType:'mouse',button:0,clientX:rect.x+rect.width*.39,
          clientY:rect.y+rect.height*.67}));
      }
      const frames = [];
      for (const delta of [0,14,14,14,14,14,14,16]) {
        clock.step(delta);frames.push(snapshot());
      }
      return {renderer:canvas.dataset.renderer,before,frames,pending:clock.pending};
    },{name,saveCrop:Boolean(sheetPath) && name==='disable'});
  } finally {await page.close();}
}

try {
  const result = {replay:{
    serve:'From development-paths/window-animation run python3 -m http.server 8080 --bind 127.0.0.1',
    check:'From skeletal-player run node tests/player-transitions.mjs http://127.0.0.1:8080/skeletal-player/ benchmark/vtuber/switch-eyes.png > benchmark/vtuber/player-transitions.json',
    dependencies:'Playwright with Chromium, or set LUIS_PLAYWRIGHT_MODULE and LUIS_CHROME_PATH',
    pixelRule:'Any RGBA channel change at a canvas pixel, relative to the preceding submitted frame',
    greenEye:'Pixels in x=[164,262) or [316,414), y=[233,312) with G>R+4, G>B+25, G>50',
    scope:'Controlled RAF and visibility events on the real page. Render continuity only, no device display cadence or subjective score.',
  },referenceRevision:oldRev,browser:browser.version(),canvas:[570,475],
    relativeTimeMs:[0,14,28,42,56,70,84,100],revisions:{}};
  for (const [version,source] of Object.entries({before:previous,after:current})) {
    const cases = {};
    result.revisions[version] = {playerSha256:createHash('sha256').update(source).digest('hex'),cases};
    for (const name of ['enable','disable','preview','reset','hidePreview','pausePreview','hideManual','unpaintedSeekTouch',
      'pausedToggle','pauseBlendResume','hiddenReplay','accessibility'])
      cases[name] = await scenario(source,name);
  }
  const {before,after} = result.revisions;
  for (const name of ['enable','disable','preview','reset','hidePreview','pausePreview','hideManual','unpaintedSeekTouch']) {
    const measurement = after.cases[name];
    assert.equal(measurement.frames[0].changed,0,name+' must preserve the last drawn character at the boundary');
    assert.ok(before.cases[name].frames[0].changed>0,'reference must reproduce '+name);
  }
  for (const name of ['hidePreview','pausePreview']) {
    const c = after.cases[name];
    assert.ok(c.frames.every(frame=>frame.position===1300 && frame.mode==='paused' && frame.changed===0));
  }
  const off = after.cases.disable;
  assert.ok(off.frames[3].greenEye>off.before.greenEye && off.frames[3].greenEye<off.frames.at(-1).greenEye);
  assert.equal(off.pending,0);
  assert.equal(after.cases.unpaintedSeekTouch.frames[0].mode,'manual');
  const paused = after.cases.pausedToggle;
  assert.equal(paused.held.changed,0);
  assert.equal(paused.offJobs,0);
  assert.equal(paused.pending,0);
  assert.ok(paused.off.greenEye > paused.paused.greenEye);
  assert.deepEqual([paused.paused.greenEye,paused.paused.position],[paused.restored.greenEye,paused.restored.position]);
  for (const name of ['pauseBlendResume','hiddenReplay']) {
    const c=after.cases[name];
    assert.equal(c.held.changed,0);
    assert.equal(c.resumed.changed,0);
    assert.equal(c.next.mode,'playing');
    assert.equal(c.next.position,c.paused.position+100);
    assert.ok(c.pending>0);
  }
  const accessible=after.cases.accessibility;
  assert.deepEqual(accessible.map(s=>[s.mode,s.disabled,s.checked,s.pending]),[
    ['manual',true,false,0],['manual',false,true,1],['paused',true,false,0],['paused',false,true,0],
  ]);
  if (sheetPath) {
    const sheetPage=await browser.newPage();
    const samples=[before,after].map(revision=>{
      const c=revision.cases.disable;
      return [c.before,...[0,2,4,6].map(i=>c.frames[i])].map(f=>({image:f.crop,green:f.greenEye}));
    });
    const png=await sheetPage.evaluate(async rows=>{
      const sheet=Object.assign(document.createElement('canvas'),{width:1450,height:375});
      const ctx=sheet.getContext('2d');
      ctx.fillStyle='#f7f7f2';ctx.fillRect(0,0,sheet.width,sheet.height);
      function label(text,x,y,size,weight,color) {
        ctx.fillStyle=color;ctx.font=weight+' '+size+'px system-ui, sans-serif';ctx.fillText(text,x,y);
      }
      label('闭眼时关闭 VTuber 表现',20,38,26,650,'#292e31');
      label('同一角色时钟 1520 ms 触发开关，原始画布 1:1 眼区裁剪。下方数字为双眼可见绿色像素数。',21,68,17,400,'#4d5354');
      const start=104, spacing=266;
      for (const [i,text] of ['切换前','0 ms','28 ms','56 ms','84 ms'].entries())
        label(text,start+spacing*i,100,16,600,'#384449');
      for (const [row,items] of rows.entries()) {
        const y=112+128*row;
        label(row?'修后':'修前',24,y+48,19,600,row?'#245d49':'#813e36');
        for (const [column,item] of items.entries()) {
          const im=new Image();im.src=item.image;await im.decode();
          const x=start+spacing*column;
          ctx.drawImage(im,x,y);
          label(String(item.green),x,y+111,16,600,'#333e40');
        }
      }
      return sheet.toDataURL('image/png').split(',')[1];
    },samples);
    await writeFile(sheetPath,Buffer.from(png,'base64'));
    await sheetPage.close();
  }
  // Each vector follows relativeTimeMs. Keep the report compact enough to compare in a diff.
  for (const revision of Object.values(result.revisions)) {
    for (const c of Object.values(revision.cases)) {
      if (!c.frames) continue;
      delete c.before.crop;
      c.changedPixels=c.frames.map(f=>f.changed);
      c.greenEye=c.frames.map(f=>f.greenEye);
      c.position=c.frames.map(f=>f.position);
      c.mode=c.frames.map(f=>f.mode);
      delete c.frames;
    }
  }
  console.log(JSON.stringify(result,null,2));
} finally {await browser.close();}
