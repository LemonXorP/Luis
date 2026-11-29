// Run against the static server, or set LUIS_WINDOW_URL to the deployed directory.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chromium }=createRequire(import.meta.url)(process.env.LUIS_PLAYWRIGHT_MODULE||'playwright');
const base=new URL(process.env.LUIS_WINDOW_URL||'http://127.0.0.1:8774/development-paths/window-animation/');
const browser=await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH||undefined});
try{
  for(const width of [390,1152]){
    const page=await browser.newPage({viewport:{width,height:844},reducedMotion:'reduce'});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(new URL('demo.html',base).href);
    await page.waitForFunction(()=>document.querySelector('#surface')?.dataset.phase==='idle');
    const box=await page.locator('#surface').boundingBox();
    for(const [u,v,zone] of [[.5,.15,'head'],[.14,.66,'left'],[.86,.66,'right']]){
      const x=box.x+u*box.width,y=box.y+v*box.height;
      await page.mouse.move(x,y);await page.mouse.down();
      assert.equal(await page.locator('#surface').getAttribute('data-zone'),zone);
      await page.mouse.move(x+30,y);assert.equal(await page.locator('#surface').getAttribute('data-phase'),'drag');
      await page.mouse.up();
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.goto(new URL('continuation.html',base).href);
    await page.waitForFunction(()=>document.querySelector('#voice')?.disabled===false);
    await page.locator('#shake').click();
    await page.waitForFunction(()=>/G([3-9]|1[0-5])\s*\//.test(document.querySelector('#screen-status').textContent));
    await page.keyboard.press('v');
    await page.waitForFunction(()=>document.querySelector('#reason').textContent.includes('模型尚未配置'));
    const packet=await page.evaluate(async()=>{
      const data=await (await fetch(document.querySelector('#order').href)).json();
      const image=new Image();image.src=data.parentImage.dataURL;await image.decode();
      const c=document.createElement('canvas');c.width=image.width;c.height=image.height;
      const ctx=c.getContext('2d');ctx.drawImage(image,0,0);
      const rgba=ctx.getImageData(0,0,c.width,c.height);
      const digest=await crypto.subtle.digest('SHA-256',rgba.data);
      const actual=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
      return {match:actual===data.parent.hash,pts:data.parent.pts,reason:data.result.reason,parent:data.parent.sourceId};
    });
    assert(packet.match && packet.pts>0 && packet.pts<1 && packet.parent.includes('motion.shake'));
    assert.equal(packet.reason,'no-provider');
    await page.waitForFunction(()=>document.querySelector('#screen-status').textContent.includes('静息'));
    await page.locator('#voice').click();
    await page.waitForFunction(()=>document.querySelector('#state').textContent.includes('已从出口回到静息'));
    assert.match(await page.locator('#quality').innerText(),/入口/);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({width,touchZones:3,events:['motion.shake','voice.start'],miss:packet,decode:await page.locator('#quality').innerText()}));
    await page.close();
  }
}finally{await browser.close();}
